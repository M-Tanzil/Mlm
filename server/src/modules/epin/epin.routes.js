// e-PINs: one-time codes that pay for a joining package.
// Lifecycle: GENERATED (in company stock) -> ISSUED (given to a member) -> USED (spent on a registration).
// BLOCKED takes a code out of use. Codes are never deleted.
// Admin: generate, issue, block/unblock, approve/reject requests. Distributor: see own e-PINs, request more.
import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../core/prisma.js';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { TX, wrap } from '../inventory/helpers.js';

const router = Router();
router.use(requireAuth);

const ADMIN = requireRole('SUPER_ADMIN', 'ADMIN');
const READ = requireRole('SUPER_ADMIN', 'ADMIN', 'DISTRIBUTOR');
const DIST = requireRole('DISTRIBUTOR');
const isAdmin = (req) => ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role);

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
const makeCode = () => Array.from(crypto.randomBytes(12), (b) => ALPHABET[b % ALPHABET.length]).join('');

const parseId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  return id;
};

async function myMemberId(db, req) {
  const [me] = await db.$queryRawUnsafe(`SELECT id::int AS id FROM members WHERE user_id = $1::bigint`, req.user.sub);
  if (!me) throw forbidden('No member profile for this user');
  return me.id;
}

async function activePackage(db, id) {
  const [p] = await db.$queryRawUnsafe(`SELECT id::int AS id, active FROM packages WHERE id = $1::bigint`, id);
  if (!p) throw notFound('Package not found');
  if (!p.active) throw badRequest('This package is not active');
}

async function memberByCode(db, code) {
  const [m] = await db.$queryRawUnsafe(
    `SELECT id::int AS id FROM members WHERE member_code = $1`, String(code).trim().toUpperCase());
  if (!m) throw notFound('Member not found');
  return m.id;
}

// create `qty` fresh codes; issuedTo = member id or null
async function createPins(tx, { packageId, qty, issuedTo = null, requestId = null, createdBy }) {
  const codes = Array.from({ length: qty }, makeCode);
  return tx.$queryRawUnsafe(
    `INSERT INTO epins (code, package_id, status, issued_to, issued_at, request_id, created_by)
     SELECT c, $2::bigint, $3::text, $4::bigint, CASE WHEN $4::bigint IS NULL THEN NULL ELSE now() END, $5::bigint, $6::bigint
       FROM unnest($1::text[]) AS c
     RETURNING id::int AS id, code`,
    codes, packageId, issuedTo ? 'ISSUED' : 'GENERATED', issuedTo, requestId, createdBy);
}

// ---------------- requests (must come before /:id) ----------------

const requestSchema = z.object({
  packageId: z.coerce.number().int().positive(),
  qty: z.coerce.number().int().min(1).max(100),
});

router.post('/requests', DIST, wrap(async (req, res) => {
  const d = requestSchema.parse(req.body);
  const memberId = await myMemberId(prisma, req);
  await activePackage(prisma, d.packageId);
  const [r] = await prisma.$queryRawUnsafe(
    `INSERT INTO epin_requests (member_id, package_id, qty) VALUES ($1::bigint, $2::bigint, $3)
     RETURNING id::int AS id, status`, memberId, d.packageId, d.qty);
  res.status(201).json(r);
}));

router.get('/requests', READ, wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const conds = [];
  const params = [];
  if (!isAdmin(req)) { params.push(await myMemberId(prisma, req)); conds.push(`r.member_id = $${params.length}::bigint`); }
  if (['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.status)) { params.push(req.query.status); conds.push(`r.status = $${params.length}`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await prisma.$queryRawUnsafe(
    `SELECT r.id::int AS id, r.qty, r.status, r.created_at, m.member_code, m.full_name,
            p.name AS package_name
       FROM epin_requests r JOIN members m ON m.id = r.member_id JOIN packages p ON p.id = r.package_id
       ${where} ORDER BY (r.status = 'PENDING') DESC, r.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`, ...params);
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM epin_requests r ${where}`, ...params);
  res.json({ rows, total: n, page, limit });
}));

// approve: create the e-PINs and issue them straight to the requesting member
router.post('/requests/:id/approve', ADMIN, wrap(async (req, res) => {
  const id = parseId(req);
  const out = await prisma.$transaction(async (tx) => {
    const [r] = await tx.$queryRawUnsafe(
      `SELECT id::int AS id, member_id::int AS member_id, package_id::int AS package_id, qty, status
         FROM epin_requests WHERE id = $1::bigint FOR UPDATE`, id);
    if (!r) throw notFound('Request not found');
    if (r.status !== 'PENDING') throw badRequest(`This request is already ${r.status.toLowerCase()}`);
    await activePackage(tx, r.package_id);
    const pins = await createPins(tx, { packageId: r.package_id, qty: r.qty, issuedTo: r.member_id, requestId: r.id, createdBy: req.user.sub });
    await tx.$executeRawUnsafe(
      `UPDATE epin_requests SET status = 'APPROVED', processed_by = $2::bigint WHERE id = $1::bigint`, id, req.user.sub);
    return { issued: pins.length };
  }, TX);
  res.json(out);
}));

router.post('/requests/:id/reject', ADMIN, wrap(async (req, res) => {
  const id = parseId(req);
  const n = await prisma.$executeRawUnsafe(
    `UPDATE epin_requests SET status = 'REJECTED', processed_by = $2::bigint WHERE id = $1::bigint AND status = 'PENDING'`,
    id, req.user.sub);
  if (!n) throw badRequest('Request not found or already processed');
  res.json({ ok: true });
}));

// ---------------- generate / issue (admin) ----------------

const generateSchema = z.object({
  packageId: z.coerce.number().int().positive(),
  qty: z.coerce.number().int().min(1).max(500),
  memberCode: z.string().trim().optional(), // optional: issue straight away
});

router.post('/generate', ADMIN, wrap(async (req, res) => {
  const d = generateSchema.parse(req.body);
  const pins = await prisma.$transaction(async (tx) => {
    await activePackage(tx, d.packageId);
    const issuedTo = d.memberCode ? await memberByCode(tx, d.memberCode) : null;
    return createPins(tx, { packageId: d.packageId, qty: d.qty, issuedTo, createdBy: req.user.sub });
  }, TX);
  res.status(201).json({ created: pins.length, codes: pins.map((p) => p.code) });
}));

const issueSchema = z.object({
  memberCode: z.string().trim().min(1, 'Enter the member code'),
  packageId: z.coerce.number().int().positive(),
  qty: z.coerce.number().int().min(1).max(500),
});

// hand over e-PINs already sitting in company stock
router.post('/issue', ADMIN, wrap(async (req, res) => {
  const d = issueSchema.parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    const memberId = await memberByCode(tx, d.memberCode);
    const rows = await tx.$queryRawUnsafe(
      `UPDATE epins SET status = 'ISSUED', issued_to = $1::bigint, issued_at = now()
        WHERE id IN (SELECT id FROM epins WHERE status = 'GENERATED' AND package_id = $2::bigint
                      ORDER BY id LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING code`, memberId, d.packageId, d.qty);
    if (rows.length < d.qty) throw badRequest(`Only ${rows.length} e-PIN(s) in stock for this package. Generate more first.`);
    return { issued: rows.length };
  }, TX);
  res.json(out);
}));

// ---------------- block / unblock (admin) ----------------

router.post('/:id/block', ADMIN, wrap(async (req, res) => {
  const n = await prisma.$executeRawUnsafe(
    `UPDATE epins SET status = 'BLOCKED' WHERE id = $1::bigint AND status IN ('GENERATED','ISSUED')`, parseId(req));
  if (!n) throw badRequest('Only an unused e-PIN can be blocked');
  res.json({ ok: true });
}));

router.post('/:id/unblock', ADMIN, wrap(async (req, res) => {
  const n = await prisma.$executeRawUnsafe(
    `UPDATE epins SET status = CASE WHEN issued_to IS NULL THEN 'GENERATED' ELSE 'ISSUED' END
      WHERE id = $1::bigint AND status = 'BLOCKED'`, parseId(req));
  if (!n) throw badRequest('This e-PIN is not blocked');
  res.json({ ok: true });
}));

// ---------------- stock summary (admin) ----------------

router.get('/stats', ADMIN, wrap(async (_req, res) => {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT p.id::int AS package_id, p.name AS package_name,
            COUNT(*) FILTER (WHERE e.status = 'GENERATED')::int AS in_stock,
            COUNT(*) FILTER (WHERE e.status = 'ISSUED')::int AS issued,
            COUNT(*) FILTER (WHERE e.status = 'USED')::int AS used,
            COUNT(*) FILTER (WHERE e.status = 'BLOCKED')::int AS blocked
       FROM packages p LEFT JOIN epins e ON e.package_id = p.id
      GROUP BY p.id, p.name ORDER BY p.price, p.id`);
  res.json({ rows });
}));

// ---------------- list ----------------
// admin: every e-PIN; distributor: only the ones issued to them (that is where they pick a code to join with)

router.get('/', READ, wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const conds = [];
  const params = [];
  if (!isAdmin(req)) { params.push(await myMemberId(prisma, req)); conds.push(`e.issued_to = $${params.length}::bigint`); }
  if (['GENERATED', 'ISSUED', 'USED', 'BLOCKED'].includes(req.query.status)) { params.push(req.query.status); conds.push(`e.status = $${params.length}`); }
  const pkg = parseInt(req.query.packageId);
  if (pkg > 0) { params.push(pkg); conds.push(`e.package_id = $${params.length}::bigint`); }
  const q = String(req.query.q || '').trim();
  if (q) { params.push(`%${q}%`); conds.push(`(e.code ILIKE $${params.length} OR im.member_code ILIKE $${params.length} OR um.member_code ILIKE $${params.length})`); }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const from = `FROM epins e JOIN packages p ON p.id = e.package_id
                LEFT JOIN members im ON im.id = e.issued_to LEFT JOIN members um ON um.id = e.used_by`;
  const rows = await prisma.$queryRawUnsafe(
    `SELECT e.id::int AS id, e.code, e.status, p.id::int AS package_id, p.name AS package_name,
            im.member_code AS issued_to, e.issued_at, um.member_code AS used_by, e.used_at, e.created_at
       ${from} ${where} ORDER BY e.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`, ...params);
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n ${from} ${where}`, ...params);
  res.json({ rows, total: n, page, limit });
}));

export default router;