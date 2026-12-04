// Package master: a joining package has a price, BV and the products it contains.
// Read: admin, and distributors (active packages only, for the joining form). Write: admin only.
// Packages are never deleted (members and e-PINs point to them); deactivate instead.
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../core/prisma.js';
import { badRequest, notFound } from '../../core/errors.js';
import { requireAuth, requireRole } from '../../middleware/auth.js';
import { TX, wrap } from '../inventory/helpers.js';

const router = Router();
router.use(requireAuth);

const ADMIN = requireRole('SUPER_ADMIN', 'ADMIN');
const READ = requireRole('SUPER_ADMIN', 'ADMIN', 'DISTRIBUTOR');
const isAdmin = (req) => ['SUPER_ADMIN', 'ADMIN'].includes(req.user.role);

// money fits numeric(14,2): no more than 2 decimals, never negative
const money = z.coerce
  .number()
  .min(0)
  .max(99_999_999_999)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, 'Use at most 2 decimal places');

const itemsSchema = z
  .array(z.object({ product_id: z.coerce.number().int().positive(), qty: z.coerce.number().int().positive().max(10_000) }))
  .min(1, 'Add at least one product');

const createSchema = z.object({
  name: z.string().trim().min(1, 'Enter the package name').max(100),
  price: money,
  bv: money,
  active: z.boolean().optional(),
  items: itemsSchema,
});
const updateSchema = createSchema.partial();

const parseId = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) throw badRequest('Invalid id');
  return id;
};

async function getPackage(db, id) {
  const [p] = await db.$queryRawUnsafe(
    `SELECT id::int AS id, name, price::float8 AS price, bv::float8 AS bv, active FROM packages WHERE id = $1::bigint`, id);
  if (!p) return null;
  p.items = await db.$queryRawUnsafe(
    `SELECT i.product_id::int AS product_id, pr.sku, pr.name AS product_name, i.qty
       FROM package_items i JOIN products pr ON pr.id = i.product_id
      WHERE i.package_id = $1::bigint ORDER BY pr.name`, id);
  return p;
}

// merge duplicate product lines, check the products exist and are active (unless already in this package)
async function checkItems(tx, items, packageId = null) {
  const merged = new Map();
  items.forEach((i) => merged.set(i.product_id, (merged.get(i.product_id) || 0) + i.qty));
  const ids = [...merged.keys()];
  const found = await tx.$queryRawUnsafe(
    `SELECT id::int AS id, active FROM products WHERE id = ANY($1::bigint[])`, ids);
  if (found.length !== ids.length) throw badRequest('One of the products no longer exists');
  const already = new Set(
    packageId
      ? (await tx.$queryRawUnsafe(`SELECT product_id::int AS id FROM package_items WHERE package_id = $1::bigint`, packageId)).map((r) => r.id)
      : []);
  if (found.some((p) => !p.active && !already.has(p.id))) throw badRequest('An inactive product cannot be added to a package');
  return [...merged].map(([product_id, qty]) => ({ product_id, qty }));
}

async function assertNameFree(tx, name, exceptId = null) {
  const [dup] = await tx.$queryRawUnsafe(
    `SELECT 1 AS x FROM packages WHERE lower(name) = lower($1) AND ($2::bigint IS NULL OR id <> $2::bigint)`, name, exceptId);
  if (dup) throw badRequest('A package with this name already exists');
}

async function replaceItems(tx, packageId, items) {
  await tx.$executeRawUnsafe(`DELETE FROM package_items WHERE package_id = $1::bigint`, packageId);
  for (const it of items) {
    await tx.$executeRawUnsafe(
      `INSERT INTO package_items (package_id, product_id, qty) VALUES ($1::bigint, $2::bigint, $3)`, packageId, it.product_id, it.qty);
  }
}

// ---- list ----
router.get('/', READ, wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const conds = [];
  const params = [];
  const q = String(req.query.q || '').trim();
  if (q) { params.push(`%${q}%`); conds.push(`p.name ILIKE $${params.length}`); }
  // distributors only ever see active packages
  if (!isAdmin(req) || req.query.active === 'true') conds.push('p.active = true');
  if (isAdmin(req) && req.query.active === 'false') conds.push('p.active = false');
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const rows = await prisma.$queryRawUnsafe(
    `SELECT p.id::int AS id, p.name, p.price::float8 AS price, p.bv::float8 AS bv, p.active,
            (SELECT COUNT(*)::int FROM package_items i WHERE i.package_id = p.id) AS item_count
       FROM packages p ${where} ORDER BY p.price, p.id LIMIT ${limit} OFFSET ${(page - 1) * limit}`, ...params);
  const [{ n }] = await prisma.$queryRawUnsafe(`SELECT COUNT(*)::int AS n FROM packages p ${where}`, ...params);
  res.json({ rows, total: n, page, limit });
}));

// ---- one package with its products ----
router.get('/:id', READ, wrap(async (req, res) => {
  const p = await getPackage(prisma, parseId(req));
  if (!p || (!isAdmin(req) && !p.active)) throw notFound('Package not found');
  res.json(p);
}));

// ---- create ----
router.post('/', ADMIN, wrap(async (req, res) => {
  const d = createSchema.parse(req.body);
  const id = await prisma.$transaction(async (tx) => {
    await assertNameFree(tx, d.name);
    const items = await checkItems(tx, d.items);
    const [{ id: pid }] = await tx.$queryRawUnsafe(
      `INSERT INTO packages (name, price, bv, active) VALUES ($1, $2, $3, $4) RETURNING id::int AS id`,
      d.name, d.price, d.bv, d.active ?? true);
    await replaceItems(tx, pid, items);
    return pid;
  }, TX);
  res.status(201).json(await getPackage(prisma, id));
}));

// ---- update (any subset of fields; `items`, when sent, replaces the whole product list) ----
router.put('/:id', ADMIN, wrap(async (req, res) => {
  const id = parseId(req);
  const d = updateSchema.parse(req.body);
  await prisma.$transaction(async (tx) => {
    const [cur] = await tx.$queryRawUnsafe(`SELECT id FROM packages WHERE id = $1::bigint FOR UPDATE`, id);
    if (!cur) throw notFound('Package not found');
    if (d.name !== undefined) await assertNameFree(tx, d.name, id);
    await tx.$executeRawUnsafe(
      `UPDATE packages SET name = COALESCE($1, name), price = COALESCE($2, price),
                           bv = COALESCE($3, bv), active = COALESCE($4, active) WHERE id = $5::bigint`,
      d.name ?? null, d.price ?? null, d.bv ?? null, d.active ?? null, id);
    if (d.items) await replaceItems(tx, id, await checkItems(tx, d.items, id));
  }, TX);
  res.json(await getPackage(prisma, id));
}));

export default router;