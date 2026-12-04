import { useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import { api } from '../../api/client.js';
import DataTable from '../../components/DataTable.jsx';
import Modal from '../../components/Modal.jsx';
import { inputCls } from '../../components/FormField.jsx';
import { apiMessage, useList, useOptions } from '../inventory/useList.js';

const small = 'h-9 px-3 rounded-lg border border-gray-300 text-sm hover:bg-gray-50 disabled:opacity-50';
const PILL = {
  ACTIVE: 'bg-[#dcfce7] text-[#166534]', APPROVED: 'bg-[#dcfce7] text-[#166534]',
  PENDING: 'bg-[#fef3c7] text-[#92400e]', INACTIVE: 'bg-gray-200 text-gray-700',
  BLOCKED: 'bg-[#fee2e2] text-[#991b1b]', REJECTED: 'bg-[#fee2e2] text-[#991b1b]',
};
const Pill = ({ s }) => <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${PILL[s] || 'bg-gray-200'}`}>{s[0] + s.slice(1).toLowerCase()}</span>;
const when = (d) => (d ? new Date(d).toLocaleDateString() : '—');
const num = (n) => Number(n).toLocaleString('en-IN');

function Item({ label, children }) {
  return (
    <div className="flex justify-between gap-4 py-2 text-sm border-b border-[#e5e7eb] last:border-0">
      <span className="text-[#5b6472]">{label}</span>
      <span className="font-medium text-[#111827] text-right">{children}</span>
    </div>
  );
}

function Profile({ id, admin, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!id) return;
    setData(null);
    setConfirming(false);
    setError('');
    api.get(`/members/${id}`).then((r) => setData(r.data)).catch((e) => setError(apiMessage(e, 'Could not load the member')));
  }, [id]);

  async function toggle() {
    setBusy(true);
    setError('');
    try {
      const blocked = data.status === 'BLOCKED';
      await api.post(`/members/${id}/${blocked ? 'unblock' : 'block'}`);
      setData({ ...data, status: blocked ? 'ACTIVE' : 'BLOCKED' });
      setConfirming(false);
      onChanged();
    } catch (e) {
      setError(apiMessage(e, 'Could not change the status'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!id} title={data ? `${data.full_name} (${data.member_code})` : 'Member'} onClose={onClose}>
      {!data ? <p className="text-sm text-gray-500">{error || 'Loading…'}</p> : (
        <div className="space-y-4">
          <div>
            <Item label="Status"><Pill s={data.status} /></Item>
            <Item label="KYC"><Pill s={data.kyc_status} /></Item>
            <Item label="Mobile">{data.mobile || '—'}</Item>
            <Item label="Email">{data.email || '—'}</Item>
            <Item label="Package">{data.package_name || 'None'}</Item>
            <Item label="Joined">{when(data.joined_at)}</Item>
            <Item label="Sponsor">{data.sponsor_code ? `${data.sponsor_name} (${data.sponsor_code})` : '—'}</Item>
            <Item label="Placed under">{data.parent_code ? `${data.parent_code} (${data.position === 'L' ? 'Left' : 'Right'})` : 'Top of the tree'}</Item>
          </div>
          <div className="grid grid-cols-2 gap-3 text-center">
            {[['Direct members', data.direct_count], ['Total team', data.team_count],
              ['Left volume', `${num(data.left_volume)} BV`], ['Right volume', `${num(data.right_volume)} BV`],
              ['Left members', data.left_count], ['Right members', data.right_count]].map(([l, v]) => (
              <div key={l} className="rounded-lg bg-[#f4f5f9] p-3">
                <p className="text-lg font-semibold">{v}</p>
                <p className="text-xs text-[#5b6472]">{l}</p>
              </div>
            ))}
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          {confirming ? (
            <div className="rounded-lg border border-[#fecaca] bg-[#fee2e2] p-3 space-y-3">
              <p className="text-sm font-medium text-[#991b1b]">
                Block {data.full_name}? They will not be able to log in until you unblock them.
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" disabled={busy} className={small} onClick={() => setConfirming(false)}>Cancel</button>
                <button type="button" disabled={busy} className="h-9 px-3 rounded-lg bg-[#b91c1c] text-white text-sm font-semibold hover:bg-[#991b1b] disabled:opacity-60" onClick={toggle}>
                  {busy ? 'Blocking…' : 'Yes, block'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end gap-2">
              {admin && (
                <button type="button" disabled={busy} className={small} onClick={() => (data.status === 'BLOCKED' ? toggle() : setConfirming(true))}>
                  {data.status === 'BLOCKED' ? 'Unblock member' : 'Block member'}
                </button>
              )}
              <button type="button" className={small} onClick={onClose}>Close</button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

export default function MembersPage() {
  const role = useSelector((s) => s.auth.role);
  const admin = role === 'SUPER_ADMIN' || role === 'ADMIN';
  const limit = 20;
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [kyc, setKyc] = useState('');
  const [pkg, setPkg] = useState('');
  const [tick, setTick] = useState(0);
  const list = useList('/members', { page, limit, q, status: status || undefined, kyc: kyc || undefined, packageId: pkg || undefined, t: tick });
  const packages = useOptions(admin ? '/packages' : null);
  const [open, setOpen] = useState(null);
  const reset = (fn) => (e) => { fn(e.target.value); setPage(1); };

  const cols = [
    { key: 'member_code', label: 'Member', render: (r) => <span>{r.full_name}<span className="block text-xs text-gray-500">{r.member_code}</span></span> },
    { key: 'mobile', label: 'Mobile' },
    { key: 'sponsor_code', label: 'Sponsor' },
    { key: 'package_name', label: 'Package' },
    { key: 'kyc_status', label: 'KYC', render: (r) => <Pill s={r.kyc_status} /> },
    { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
    { key: 'joined_at', label: 'Joined', render: (r) => when(r.joined_at) },
    { key: 'actions', label: '', render: (r) => <div className="flex justify-end"><button type="button" className={small} onClick={() => setOpen(r.id)}>View</button></div> },
  ];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">{admin ? 'Members' : 'My Team'}</h1>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input className={inputCls} placeholder="Search name, code, mobile or email" aria-label="Search" value={q} onChange={reset(setQ)} />
        <select className={inputCls} aria-label="Status" value={status} onChange={reset(setStatus)}>
          <option value="">All statuses</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="BLOCKED">Blocked</option>
        </select>
        <select className={inputCls} aria-label="KYC" value={kyc} onChange={reset(setKyc)}>
          <option value="">All KYC</option><option value="PENDING">KYC pending</option><option value="APPROVED">KYC approved</option><option value="REJECTED">KYC rejected</option>
        </select>
        {admin && (
          <select className={inputCls} aria-label="Package" value={pkg} onChange={reset(setPkg)}>
            <option value="">All packages</option>
            {packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>
      {list.error && <p className="text-sm text-red-600">{list.error}</p>}
      <DataTable columns={cols} rows={list.rows} loading={list.loading} total={list.total} page={page} limit={limit} onPage={setPage} emptyText={admin ? 'No members yet' : 'You have no members in your team yet'} />
      <Profile id={open} admin={admin} onClose={() => setOpen(null)} onChanged={() => setTick((n) => n + 1)} />
    </div>
  );
}