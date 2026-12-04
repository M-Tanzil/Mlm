import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../core/prisma.js';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { TX, wrap } from '../inventory/helpers.js';
import { registerMember } from './member.service.js';

const router = Router();

const registerSchema = z.object({
  fullName: z.string().trim().min(2),
  mobile: z.string().min(10).max(15).optional(),
  email: z.string().email().optional(),
  password: z.string().min(6),
  sponsorCode: z.string().optional(), // admin only; distributors sponsor themselves
  parentCode: z.string().optional(), // optional manual placement
  position: z.enum(['L', 'R']).optional(),
  packageId: z.coerce.number().int().positive().optional(),
  epinCode: z.string().trim().min(1).optional(),
});

router.post(
  '/',
  requireAuth,
  requireRole('SUPER_ADMIN', 'ADMIN', 'DISTRIBUTOR'),
  async (req, res, next) => {
    try {
      const data = registerSchema.parse(req.body);
      res.status(201).json(await registerMember(req.user, data));
    } catch (e) {
      next(e);
    }
  }
);

// ---------------- list and profile ----------------
// admin: every member. distributor: only their own sponsor downline ("My Team"), never anyone else.

const READ = requireRole('SUPER_ADMIN', 'ADMIN', 'DISTRIBUTOR');
const ADMIN = requireRole('SUPER_ADMIN', 'ADMIN');
const isAdmin = (req) => ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role);

async function myPath(req) {
  const [me] = await prisma.$queryRawUnsafe(
    `SELECT sponsor_path::text AS p FROM members WHERE user_id = $1::bigint`, req.user.sub);
  if (!me) throw forbidden('No member profile for this user');
  return me.p;
}

router.get('/', requireAuth, READ, wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const conds = [];
  const params = [];
  if (!isAdmin(req)) {
    params.push(await myPath(req), req.user.sub);
    conds.push(`m.sponsor_path <@ $${params.length - 1}::ltree AND m.user_id <> $${params.length}::bigint`);
  }
  if (['ACTIVE', 'INACTIVE', 'BLOCKED'].includes(req.query.status)) { params.push(req.query.status); conds.push(`m.status = $${params.length}`); }
  if (['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.kyc)) { params.push(req.query.kyc); conds.push(`m.kyc_status = $${params.length}`); }
  const pkg = parseInt(req.query.packageId);
  if (pkg > 0) { params.push(pkg); conds.push(`m.package_id = $${params.length}::bigint`); }
  const q = String(req.query.q || '').trim();
  if (q) {
    params.push(`%${q}%`);
    conds.push(`(m.member_code ILIKE $${params.length} OR m.full_name ILIKE $${params.length} OR u.mobile ILIKE $${params.length} OR u.email::text ILIKE $${params.length})`);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const from = `FROM members m JOIN users u ON u.id = m.user_id
                LEFT JOIN members s ON s.id = m.sponsor_id LEFT JOIN packages p ON p.id = m.package_id`;
  const rows = await prisma.$queryRawUnsafe(
    `SELECT m.id::int AS id, m.member_code, m.full_name, u.mobile, u.email::text AS email,
            s.member_code AS sponsor_code, p.name AS package_name, m.kyc_status, m.status, m.joined_at
       ${from} ${where} ORDER BY m.id DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`, ...params);
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n ${from} ${where}`, ...params);
  res.json({ rows, total: n, page, limit });
}));

router.get('/:id', requireAuth, READ, wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  const scope = isAdmin(req) ? '' : `AND m.sponsor_path <@ $2::ltree AND m.id <> (SELECT id FROM members WHERE user_id = $3::bigint)`;
  const args = isAdmin(req) ? [id] : [id, await myPath(req), req.user.sub];
  const [m] = await prisma.$queryRawUnsafe(
    `SELECT m.id::int AS id, m.member_code, m.full_name, u.mobile, u.email::text AS email, m.status, m.kyc_status,
            m.joined_at, m.position, m.depth, p.name AS package_name, p.price::float8 AS package_price,
            s.member_code AS sponsor_code, s.full_name AS sponsor_name, pa.member_code AS parent_code,
            COALESCE(v.left_volume, 0)::float8 AS left_volume, COALESCE(v.right_volume, 0)::float8 AS right_volume,
            COALESCE(v.left_count, 0) AS left_count, COALESCE(v.right_count, 0) AS right_count,
            (SELECT COUNT(*)::int FROM members d WHERE d.sponsor_id = m.id) AS direct_count,
            (SELECT COUNT(*)::int FROM members d WHERE d.sponsor_path <@ m.sponsor_path AND d.id <> m.id) AS team_count
       FROM members m JOIN users u ON u.id = m.user_id
       LEFT JOIN members s ON s.id = m.sponsor_id LEFT JOIN members pa ON pa.id = m.parent_id
       LEFT JOIN packages p ON p.id = m.package_id LEFT JOIN binary_volume v ON v.member_id = m.id
      WHERE m.id = $1::bigint ${scope}`, ...args);
  if (!m) throw notFound('Member not found');
  res.json(m);
}));

// block / unblock: a blocked member cannot log in (login and token refresh both check users.status)
async function setStatus(req, res, status) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  await prisma.$transaction(async (tx) => {
    const [m] = await tx.$queryRawUnsafe(`SELECT user_id::int AS user_id FROM members WHERE id = $1::bigint FOR UPDATE`, id);
    if (!m) throw notFound('Member not found');
    await tx.$executeRawUnsafe(`UPDATE members SET status = $2 WHERE id = $1::bigint`, id, status);
    await tx.$executeRawUnsafe(`UPDATE users SET status = $2 WHERE id = $1::bigint`, m.user_id, status === 'BLOCKED' ? 'BLOCKED' : 'ACTIVE');
  }, TX);
  res.json({ ok: true, status });
}
router.post('/:id/block', requireAuth, ADMIN, wrap((req, res) => setStatus(req, res, 'BLOCKED')));
router.post('/:id/unblock', requireAuth, ADMIN, wrap((req, res) => setStatus(req, res, 'ACTIVE')));

export default router;