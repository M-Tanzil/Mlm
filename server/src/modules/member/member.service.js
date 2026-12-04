import bcrypt from 'bcrypt';
import { prisma } from '../../core/prisma.js';
import { AppError, badRequest, forbidden, notFound } from '../../core/errors.js';
import { events } from '../../core/events.js';
import { sendNotification } from '../notification/notification.service.js';

// Next human-readable member code: MB0000001, MB0000002, ...
async function nextMemberCode(tx) {
  const [row] = await tx.$queryRaw`
    INSERT INTO sequences (name, prefix, next_value) VALUES ('member', 'MB', 2)
    ON CONFLICT (name) DO UPDATE SET next_value = sequences.next_value + 1
    RETURNING prefix, (next_value - 1)::int AS num`;
  return `${row.prefix}${String(row.num).padStart(7, '0')}`;
}

async function findByCode(tx, code) {
  const [m] = await tx.$queryRaw`
    SELECT id::text AS id, member_code, path::text AS path, depth,
           sponsor_path::text AS sponsor_path
      FROM members WHERE member_code = ${code}`;
  return m;
}

// First free binary slot under the sponsor: shallowest level first, LEFT before RIGHT
async function autoPlace(tx, sponsorPath) {
  const [slot] = await tx.$queryRaw`
    SELECT m.id::text AS id, m.member_code, m.path::text AS path, m.depth, s.pos
      FROM members m
     CROSS JOIN (VALUES ('L'), ('R')) AS s(pos)
     WHERE m.path <@ ${sponsorPath}::ltree
       AND NOT EXISTS (SELECT 1 FROM members c WHERE c.parent_id = m.id AND c.position = s.pos)
     ORDER BY m.depth, m.id, s.pos
     LIMIT 1`;
  return slot;
}

export async function registerMember(actor, input) {
    const { fullName, mobile, email, password, sponsorCode, parentCode, position, packageId, epinCode } = input;

  // Hash outside the transaction: bcrypt is slow and would eat into the transaction timeout
  const hash = await bcrypt.hash(password, 12);

  let result;
  try {
    result = await prisma.$transaction(
      async (tx) => {
        // 1. Who is the sponsor?
        let sponsor = null;
        if (actor.role === 'DISTRIBUTOR') {
          const [me] = await tx.$queryRaw`
            SELECT id::text AS id, member_code, path::text AS path, depth,
                   sponsor_path::text AS sponsor_path
              FROM members WHERE user_id = ${actor.sub}::bigint`;
          if (!me) throw forbidden('No member profile for this user');
          sponsor = me;
        } else if (sponsorCode) {
          sponsor = await findByCode(tx, sponsorCode);
          if (!sponsor) throw notFound('Sponsor not found');
        } else {
          const [{ c }] = await tx.$queryRaw`SELECT count(*)::int AS c FROM members`;
          if (c > 0) throw badRequest('sponsorCode is required');
          // else: this is the very first member (root of the tree)
        }

        // 2. Where in the binary tree?
        let parent = null;
        let pos = null;
        if (sponsor) {
          if (parentCode && position) {
            parent = await findByCode(tx, parentCode);
            if (!parent) throw notFound('Parent not found');
            const [{ ok }] = await tx.$queryRaw`
              SELECT (${parent.path}::ltree <@ ${sponsor.path}::ltree) AS ok`;
            if (!ok) throw badRequest('Parent is not in the sponsor binary downline');
            const [taken] = await tx.$queryRaw`
              SELECT 1 AS x FROM members WHERE parent_id = ${parent.id}::bigint AND position = ${position}`;
            if (taken) throw new AppError(409, 'That binary slot is already taken');
            pos = position;
          } else {
            const slot = await autoPlace(tx, sponsor.path);
            if (!slot) throw new AppError(500, 'No free slot found');
            parent = slot;
            pos = slot.pos;
          }
        }
                // 2b. e-PIN: a distributor must pay for a package with an e-PIN issued to them.
        // Admins may register with a package without one (e.g. cash joining).
        let epin = null;
        const isDist = actor.role === 'DISTRIBUTOR';
        if (isDist && packageId && !epinCode) throw badRequest('An e-PIN is required to join with a package');
        if (epinCode) {
          if (!packageId) throw badRequest('Choose the package this e-PIN is for');
          const [pin] = await tx.$queryRaw`
            SELECT id::text AS id, package_id::text AS package_id, status, issued_to::text AS issued_to
              FROM epins WHERE code = ${epinCode.trim().toUpperCase()} FOR UPDATE`;
          if (!pin) throw badRequest('Invalid e-PIN');
          const usable = pin.status === 'ISSUED' || (!isDist && pin.status === 'GENERATED');
          if (!usable) throw badRequest('This e-PIN cannot be used (already used, blocked or not issued)');
          if (pin.package_id !== String(packageId)) throw badRequest('This e-PIN is for a different package');
          if (isDist && pin.issued_to !== sponsor.id) throw badRequest('This e-PIN was not issued to you');
          epin = pin;
        }

        // 3. Login + member rows
        const memberCode = await nextMemberCode(tx);
        const [user] = await tx.$queryRaw`
          INSERT INTO users (role_id, login_id, email, mobile, password_hash)
          SELECT id, ${memberCode}, ${email ?? null}::citext, ${mobile ?? null}, ${hash}
            FROM roles WHERE code = 'DISTRIBUTOR'
          RETURNING id::text AS id`;

        const depth = parent ? parent.depth + 1 : 0;
        const [m] = await tx.$queryRaw`
          INSERT INTO members (member_code, user_id, sponsor_id, parent_id, position,
                               path, depth, package_id, full_name)
          VALUES (${memberCode}, ${user.id}::bigint, ${sponsor?.id ?? null}::bigint,
                  ${parent?.id ?? null}::bigint, ${pos}, 'tmp'::ltree, ${depth}::int,
                  ${packageId ?? null}::bigint, ${fullName})
          RETURNING id::text AS id`;

                  if (epin) {
          await tx.$executeRaw`
            UPDATE epins SET status = 'USED', used_by = ${m.id}::bigint, used_at = now()
             WHERE id = ${epin.id}::bigint`;
        }
        // 4. Paths use the member id as the label (needs the id, so set after insert)
        const binaryPath = parent ? `${parent.path}.${m.id}` : m.id;
        const sponsorPath = sponsor ? `${sponsor.sponsor_path}.${m.id}` : m.id;
        await tx.$executeRaw`
          UPDATE members SET path = ${binaryPath}::ltree, sponsor_path = ${sponsorPath}::ltree
           WHERE id = ${m.id}::bigint`;
        await tx.$executeRaw`INSERT INTO binary_volume (member_id) VALUES (${m.id}::bigint)`;

                // 5. Binary volume: every ancestor gets +1 member, and +package BV, on the side this member sits under
        let bv = 0;
        if (packageId) {
          const [pk] = await tx.$queryRaw`SELECT bv::float8 AS bv FROM packages WHERE id = ${packageId}::bigint`;
          bv = pk?.bv ?? 0;
        }
        await tx.$executeRaw`
          UPDATE binary_volume v SET
                 left_volume  = v.left_volume  + CASE WHEN c.position = 'L' THEN ${bv}::numeric ELSE 0 END,
                 right_volume = v.right_volume + CASE WHEN c.position = 'R' THEN ${bv}::numeric ELSE 0 END,
                 left_count   = v.left_count   + CASE WHEN c.position = 'L' THEN 1 ELSE 0 END,
                 right_count  = v.right_count  + CASE WHEN c.position = 'R' THEN 1 ELSE 0 END,
                 updated_at   = now()
            FROM members c
           WHERE c.parent_id = v.member_id AND c.path @> ${binaryPath}::ltree`;

        return {
          memberId: m.id,
          userId: user.id,
          memberCode,
          loginId: memberCode,
          sponsorCode: sponsor?.member_code ?? null,
          parentCode: parent?.member_code ?? null,
          position: pos,
        };
      },
      { maxWait: 10000, timeout: 30000 }
    );
  } catch (e) {
    // 23505 = unique violation (email already used, or two people took the same slot)
    if (e?.meta?.code === '23505') {
      throw new AppError(409, 'Email or binary slot already in use');
    }
    throw e;
  }

  // After the commit, so a failure here can never undo a registration that already succeeded.
  // MEMBER_JOINED queues the joining package delivery (Akash's listener) and later the bonus engine.
  try {
    if (packageId) events.emit('MEMBER_JOINED', { memberId: Number(result.memberId), packageId });
    sendNotification(result.userId, 'WELCOME', { name: fullName, member_code: result.memberCode }).catch((e) =>
      console.error('[member] welcome notification failed', e.message)
    );
  } catch (e) {
    console.error('[member] post-join hooks failed', e.message);
  }

  const { userId: _userId, ...publicResult } = result;
  return publicResult;
}