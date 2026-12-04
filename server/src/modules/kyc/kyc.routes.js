// KYC: members upload PAN, Aadhaar and bank proof, and save bank details; admin reviews each document.
// A member's overall status (members.kyc_status): any current document REJECTED -> REJECTED,
// all three current documents APPROVED -> APPROVED, otherwise PENDING. Payouts will require APPROVED.
// Files are private: they live outside /uploads (which is public) and are served only to the owner and admins.
import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';
import { prisma } from '../../core/prisma.js';
import { badRequest, forbidden, notFound } from '../../core/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { TX, wrap } from '../inventory/helpers.js';
import { sendNotification } from '../notification/notification.service.js';

const router = Router();
router.use(requireAuth);

const ADMIN = requireRole('SUPER_ADMIN', 'ADMIN');
const DIST = requireRole('DISTRIBUTOR');
const DOC_TYPES = ['PAN', 'AADHAAR', 'BANK_PROOF'];
const DOC_LABEL = { PAN: 'PAN card', AADHAAR: 'Aadhaar card', BANK_PROOF: 'Bank proof' };

const kycDir = path.resolve('private', 'kyc');
fs.mkdirSync(kycDir, { recursive: true });

const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'application/pdf': '.pdf' };
const upload = multer({
  storage: multer.diskStorage({
    destination: kycDir,
    filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}${EXT[file.mimetype]}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024, files: 1 }, // 2 MB
  fileFilter: (_req, file, cb) =>
    EXT[file.mimetype] ? cb(null, true) : cb(badRequest('Upload a PNG, JPG or PDF file')),
});

// the declared type can be faked; check the real first bytes
function realType(file) {
  const fd = fs.openSync(file, 'r');
  const b = Buffer.alloc(8);
  fs.readSync(fd, b, 0, 8, 0);
  fs.closeSync(fd);
  if (b.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (b.slice(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (b.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  return null;
}
const drop = (file) => file && fs.promises.unlink(file).catch(() => {});

const parseId = (v) => {
  const id = Number(v);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  return id;
};
const isAdmin = (req) => ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role);

async function myMember(db, req) {
  const [m] = await db.$queryRawUnsafe(
    `SELECT id::int AS id, member_code, full_name, user_id::int AS user_id FROM members WHERE user_id = $1::bigint`, req.user.sub);
  if (!m) throw forbidden('No member profile for this user');
  return m;
}

// latest document of each type for a member
const CURRENT = `SELECT DISTINCT ON (doc_type) id::int AS id, doc_type, status, remarks, doc_number, created_at, reviewed_at
                   FROM kyc_documents WHERE member_id = $1::bigint ORDER BY doc_type, id DESC`;

async function recompute(tx, memberId) {
  const docs = await tx.$queryRawUnsafe(CURRENT, memberId);
  let status = 'PENDING';
  if (docs.some((d) => d.status === 'REJECTED')) status = 'REJECTED';
  else if (DOC_TYPES.every((t) => docs.find((d) => d.doc_type === t)?.status === 'APPROVED')) status = 'APPROVED';
  await tx.$executeRawUnsafe(`UPDATE members SET kyc_status = $2 WHERE id = $1::bigint`, memberId, status);
  return status;
}

async function getBank(db, memberId) {
  const [b] = await db.$queryRawUnsafe(
    `SELECT account_name, account_no, ifsc, bank_name, branch FROM member_bank WHERE member_id = $1::bigint`, memberId);
  return b || null;
}

// ---------------- member: own KYC ----------------

router.get('/me', DIST, wrap(async (req, res) => {
  const m = await myMember(prisma, req);
  const [{ kyc_status }] = await prisma.$queryRawUnsafe(`SELECT kyc_status FROM members WHERE id = $1::bigint`, m.id);
  const docs = await prisma.$queryRawUnsafe(CURRENT, m.id);
  const bank = await getBank(prisma, m.id);
  res.json({ status: kyc_status, documents: docs, bank });
}));

router.post('/documents', DIST, (req, res, next) =>
  upload.single('file')(req, res, (err) => (err ? next(err.code === 'LIMIT_FILE_SIZE' ? badRequest('The file must be 2 MB or smaller') : err) : next())),
  wrap(async (req, res) => {
    const file = req.file?.path;
    try {
      const docType = String(req.body.docType || '').toUpperCase();
      if (!DOC_TYPES.includes(docType)) throw badRequest('Choose the document type');
      if (!file) throw badRequest('Choose a file to upload');
      if (realType(file) !== req.file.mimetype) throw badRequest('That file is not a valid PNG, JPG or PDF');
      let docNumber = null;
      if (docType === 'PAN') {
        docNumber = String(req.body.docNumber || '').trim().toUpperCase();
        if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(docNumber)) throw badRequest('Enter a valid PAN number, e.g. ABCDE1234F');
      }
      const m = await myMember(prisma, req);
      const [cur] = await prisma.$queryRawUnsafe(
        `SELECT status FROM kyc_documents WHERE member_id = $1::bigint AND doc_type = $2 ORDER BY id DESC LIMIT 1`, m.id, docType);
      if (cur?.status === 'APPROVED') throw badRequest('This document is already approved');
      await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `INSERT INTO kyc_documents (member_id, doc_type, file_url, doc_number) VALUES ($1::bigint, $2, $3, $4)`,
          m.id, docType, path.basename(file), docNumber);
        await recompute(tx, m.id);
      }, TX);
      res.status(201).json({ ok: true });
    } catch (e) {
      drop(file);
      throw e;
    }
  }));

const bankSchema = z.object({
  account_name: z.string().trim().min(2).max(100),
  account_no: z.string().trim().regex(/^\d{9,18}$/, 'Account number must be 9 to 18 digits'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC code'),
  bank_name: z.string().trim().min(2).max(100),
  branch: z.string().trim().max(100).optional(),
});

router.put('/bank', DIST, wrap(async (req, res) => {
  const d = bankSchema.parse(req.body);
  const m = await myMember(prisma, req);
  const [{ kyc_status }] = await prisma.$queryRawUnsafe(`SELECT kyc_status FROM members WHERE id = $1::bigint`, m.id);
  if (kyc_status === 'APPROVED') throw badRequest('Your KYC is approved. Contact support to change bank details.');
  await prisma.$executeRawUnsafe(
    `INSERT INTO member_bank (member_id, account_name, account_no, ifsc, bank_name, branch)
     VALUES ($1::bigint, $2, $3, $4, $5, $6)
     ON CONFLICT (member_id) DO UPDATE SET account_name = $2, account_no = $3, ifsc = $4, bank_name = $5, branch = $6`,
    m.id, d.account_name, d.account_no, d.ifsc, d.bank_name, d.branch ?? null);
  res.json({ ok: true });
}));

// ---------------- file download: owner or admin ----------------

router.get('/documents/:id/file', wrap(async (req, res) => {
  const [d] = await prisma.$queryRawUnsafe(
    `SELECT k.file_url, m.user_id::int AS owner FROM kyc_documents k JOIN members m ON m.id = k.member_id WHERE k.id = $1::bigint`,
    parseId(req.params.id));
  if (!d) throw notFound('Document not found');
  if (!isAdmin(req) && String(d.owner) !== String(req.user.sub)) throw forbidden();
  const file = path.join(kycDir, path.basename(d.file_url));
  if (!fs.existsSync(file)) throw notFound('File is missing');
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  res.sendFile(file);
}));

// ---------------- admin: review ----------------

router.get('/submissions', ADMIN, wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const conds = [`EXISTS (SELECT 1 FROM kyc_documents k WHERE k.member_id = m.id)`];
  const params = [];
  if (['PENDING', 'APPROVED', 'REJECTED'].includes(req.query.status)) { params.push(req.query.status); conds.push(`m.kyc_status = $${params.length}`); }
  const q = String(req.query.q || '').trim();
  if (q) { params.push(`%${q}%`); conds.push(`(m.member_code ILIKE $${params.length} OR m.full_name ILIKE $${params.length})`); }
  const where = `WHERE ${conds.join(' AND ')}`;
  const rows = await prisma.$queryRawUnsafe(
    `SELECT m.id::int AS id, m.member_code, m.full_name, m.kyc_status,
            (SELECT COUNT(*)::int FROM (SELECT DISTINCT ON (doc_type) status FROM kyc_documents k
               WHERE k.member_id = m.id ORDER BY doc_type, id DESC) c WHERE c.status = 'PENDING') AS pending_docs,
            (SELECT MAX(created_at) FROM kyc_documents k WHERE k.member_id = m.id) AS last_submitted
       FROM members m ${where}
      ORDER BY (m.kyc_status = 'PENDING') DESC, last_submitted DESC LIMIT ${limit} OFFSET ${(page - 1) * limit}`, ...params);
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM members m ${where}`, ...params);
  res.json({ rows, total: n, page, limit });
}));

router.get('/members/:id', ADMIN, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  const [m] = await prisma.$queryRawUnsafe(
    `SELECT id::int AS id, member_code, full_name, kyc_status FROM members WHERE id = $1::bigint`, id);
  if (!m) throw notFound('Member not found');
  const documents = await prisma.$queryRawUnsafe(CURRENT, id);
  res.json({ member: m, documents, bank: await getBank(prisma, id) });
}));

async function review(req, res, approve) {
  const id = parseId(req.params.id);
  const remarks = approve ? null : String(req.body?.remarks || '').trim();
  if (!approve && remarks.length < 3) throw badRequest('Enter the reason for rejecting');
  const out = await prisma.$transaction(async (tx) => {
    const [d] = await tx.$queryRawUnsafe(
      `SELECT k.id::int AS id, k.doc_type, k.status, k.member_id::int AS member_id, m.user_id::int AS user_id, m.full_name, m.member_code
         FROM kyc_documents k JOIN members m ON m.id = k.member_id WHERE k.id = $1::bigint FOR UPDATE OF k`, id);
    if (!d) throw notFound('Document not found');
    const [latest] = await tx.$queryRawUnsafe(
      `SELECT id::int AS id FROM kyc_documents WHERE member_id = $1::bigint AND doc_type = $2 ORDER BY id DESC LIMIT 1`, d.member_id, d.doc_type);
    if (latest.id !== d.id) throw badRequest('A newer upload replaced this document');
    if (d.status !== 'PENDING') throw badRequest(`This document is already ${d.status.toLowerCase()}`);
    if (approve && d.doc_type === 'BANK_PROOF' && !(await getBank(tx, d.member_id))) {
      throw badRequest('The member has not saved bank details yet');
    }
    await tx.$executeRawUnsafe(
      `UPDATE kyc_documents SET status = $2, remarks = $3, reviewed_by = $4::bigint, reviewed_at = now() WHERE id = $1::bigint`,
      id, approve ? 'APPROVED' : 'REJECTED', remarks, req.user.sub);
    const before = await tx.$queryRawUnsafe(`SELECT kyc_status FROM members WHERE id = $1::bigint`, d.member_id);
    const status = await recompute(tx, d.member_id);
    return { d, status, becameApproved: status === 'APPROVED' && before[0].kyc_status !== 'APPROVED' };
  }, TX);

  // after commit; a notification problem must not undo the review
  try {
    if (!approve) {
      sendNotification(out.d.user_id, 'KYC_REJECTED', { name: out.d.full_name, document: DOC_LABEL[out.d.doc_type], reason: remarks })
        .catch((e) => console.error('[kyc] notification failed', e.message));
    } else if (out.becameApproved) {
      sendNotification(out.d.user_id, 'KYC_APPROVED', { name: out.d.full_name })
        .catch((e) => console.error('[kyc] notification failed', e.message));
    }
  } catch (e) {
    console.error('[kyc] notification failed', e.message);
  }
  res.json({ ok: true, kycStatus: out.status });
}

router.post('/documents/:id/approve', ADMIN, wrap((req, res) => review(req, res, true)));
router.post('/documents/:id/reject', ADMIN, wrap((req, res) => review(req, res, false)));

export default router;