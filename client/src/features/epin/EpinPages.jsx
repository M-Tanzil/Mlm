import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import DataTable from '../../components/DataTable.jsx';
import Modal from '../../components/Modal.jsx';
import FormField, { inputCls } from '../../components/FormField.jsx';
import { apiMessage, useList, useOptions } from '../inventory/useList.js';

const btn = 'h-11 rounded-lg px-5 text-sm font-semibold disabled:opacity-60';
const primary = `${btn} bg-indigo-600 text-white hover:bg-indigo-700`;
const ghost = `${btn} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50`;
const small = 'h-9 px-3 rounded-lg border border-gray-300 text-sm hover:bg-gray-50';

const PILL = {
  GENERATED: 'bg-gray-200 text-gray-700',
  ISSUED: 'bg-[#fef3c7] text-[#92400e]',
  USED: 'bg-[#dcfce7] text-[#166534]',
  BLOCKED: 'bg-[#fee2e2] text-[#991b1b]',
  PENDING: 'bg-[#fef3c7] text-[#92400e]',
  APPROVED: 'bg-[#dcfce7] text-[#166534]',
  REJECTED: 'bg-[#fee2e2] text-[#991b1b]',
};
const LABEL = { GENERATED: 'In stock' };
const Pill = ({ s }) => (
  <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${PILL[s] || 'bg-gray-200'}`}>{LABEL[s] || s[0] + s.slice(1).toLowerCase()}</span>
);
const when = (d) => (d ? new Date(d).toLocaleDateString() : '—');

function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={small} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1500); } catch { /* clipboard blocked */ }
    }}>{done ? 'Copied' : label}</button>
  );
}

function PackageSelect({ id, value, onChange, packages, all }) {
  return (
    <select id={id} className={inputCls} value={value} onChange={onChange}>
      <option value="">{all ? 'All packages' : 'Choose a package'}</option>
      {packages.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

/* ----------------------------- Admin ----------------------------- */

export function EpinsPage() {
  const limit = 20;
  const [tab, setTab] = useState('pins');
  const [tick, setTick] = useState(0);
  const refresh = () => setTick((n) => n + 1);

  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [pkg, setPkg] = useState('');
  const pins = useList('/epins', { page, limit, q, status: status || undefined, packageId: pkg || undefined, t: tick });

  const [rpage, setRpage] = useState(1);
  const [rstatus, setRstatus] = useState('PENDING');
  const reqs = useList('/epins/requests', { page: rpage, limit, status: rstatus || undefined, t: tick });

  const packages = useOptions('/packages');
  const [stats, setStats] = useState([]);
  useEffect(() => {
    api.get('/epins/stats').then((r) => setStats(r.data.rows)).catch(() => setStats([]));
  }, [tick]);

  const [pageError, setPageError] = useState('');
  const [modal, setModal] = useState(null); // 'generate' | 'issue' | null
  const [form, setForm] = useState({ packageId: '', qty: 10, memberCode: '' });
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(null); // codes just generated
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  function open(kind) {
    setForm({ packageId: '', qty: 10, memberCode: '' });
    setFormError('');
    setCreated(null);
    setModal(kind);
  }

  async function submit(e) {
    e.preventDefault();
    const qty = Number(form.qty);
    if (!form.packageId) return setFormError('Choose a package');
    if (!Number.isInteger(qty) || qty < 1) return setFormError('Enter a quantity of 1 or more');
    if (modal === 'issue' && !form.memberCode.trim()) return setFormError('Enter the member code');
    setSaving(true);
    setFormError('');
    try {
      if (modal === 'generate') {
        const { data } = await api.post('/epins/generate', {
          packageId: Number(form.packageId), qty, ...(form.memberCode.trim() && { memberCode: form.memberCode.trim() }),
        });
        setCreated(data.codes);
      } else {
        await api.post('/epins/issue', { packageId: Number(form.packageId), qty, memberCode: form.memberCode.trim() });
        setModal(null);
      }
      setPage(1);
      refresh();
    } catch (err) {
      setFormError(apiMessage(err, 'Could not complete this'));
    } finally {
      setSaving(false);
    }
  }

  async function act(url, fallback) {
    setPageError('');
    try { await api.post(url); refresh(); } catch (err) { setPageError(apiMessage(err, fallback)); }
  }

  const pinCols = [
    { key: 'code', label: 'e-PIN', render: (r) => <span className="font-mono tracking-wide">{r.code}</span> },
    { key: 'package_name', label: 'Package' },
    { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
    { key: 'issued_to', label: 'Issued to' },
    { key: 'used_by', label: 'Used by' },
    { key: 'created_at', label: 'Created', render: (r) => when(r.created_at) },
    {
      key: 'actions', label: '',
      render: (r) => (
        <div className="flex justify-end gap-2">
          {['GENERATED', 'ISSUED'].includes(r.status) && <button type="button" className={small} onClick={() => act(`/epins/${r.id}/block`, 'Could not block')}>Block</button>}
          {r.status === 'BLOCKED' && <button type="button" className={small} onClick={() => act(`/epins/${r.id}/unblock`, 'Could not unblock')}>Unblock</button>}
        </div>
      ),
    },
  ];

  const reqCols = [
    { key: 'member_code', label: 'Member', render: (r) => <span>{r.full_name}<span className="block text-xs text-gray-500">{r.member_code}</span></span> },
    { key: 'package_name', label: 'Package' },
    { key: 'qty', label: 'Quantity' },
    { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
    { key: 'created_at', label: 'Requested', render: (r) => when(r.created_at) },
    {
      key: 'actions', label: '',
      render: (r) => r.status === 'PENDING' && (
        <div className="flex justify-end gap-2">
          <button type="button" className={small} onClick={() => act(`/epins/requests/${r.id}/approve`, 'Could not approve')}>Approve</button>
          <button type="button" className={small} onClick={() => act(`/epins/requests/${r.id}/reject`, 'Could not reject')}>Reject</button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">e-PINs</h1>
        <div className="flex gap-2">
          <button type="button" className={ghost} onClick={() => open('issue')}>Issue from stock</button>
          <button type="button" className={primary} onClick={() => open('generate')}>Generate e-PINs</button>
        </div>
      </div>

      {stats.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {stats.map((s) => (
            <div key={s.package_id} className="rounded-[14px] border border-[#e5e7eb] bg-white p-4">
              <p className="text-sm font-semibold text-[#111827]">{s.package_name}</p>
              <div className="mt-2 grid grid-cols-4 gap-2 text-center">
                {[['In stock', s.in_stock], ['Issued', s.issued], ['Used', s.used], ['Blocked', s.blocked]].map(([l, v]) => (
                  <div key={l}><p className="text-lg font-semibold">{v}</p><p className="text-[11px] text-[#5b6472]">{l}</p></div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        {[['pins', 'All e-PINs'], ['requests', 'Requests']].map(([k, l]) => (
          <button key={k} type="button" onClick={() => setTab(k)}
            className={`h-10 rounded-lg px-4 text-sm font-medium ${tab === k ? 'bg-indigo-600 text-white' : 'border border-gray-300 text-gray-700'}`}>{l}</button>
        ))}
      </div>

      {pageError && <p className="text-sm text-red-600">{pageError}</p>}

      {tab === 'pins' ? (
        <>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input className={inputCls} placeholder="Search code or member" aria-label="Search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
            <select className={inputCls} aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              <option value="GENERATED">In stock</option>
              <option value="ISSUED">Issued</option>
              <option value="USED">Used</option>
              <option value="BLOCKED">Blocked</option>
            </select>
            <PackageSelect id="f-pkg" all value={pkg} onChange={(e) => { setPkg(e.target.value); setPage(1); }} packages={packages} />
          </div>
          {pins.error && <p className="text-sm text-red-600">{pins.error}</p>}
          <DataTable columns={pinCols} rows={pins.rows} loading={pins.loading} total={pins.total} page={page} limit={limit} onPage={setPage} emptyText="No e-PINs yet" />
        </>
      ) : (
        <>
                    <div className="sm:w-56">
            <select className={inputCls} aria-label="Request status" value={rstatus} onChange={(e) => { setRstatus(e.target.value); setRpage(1); }}>
              <option value="PENDING">Pending</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="">All</option>
            </select>
          </div>
          {reqs.error && <p className="text-sm text-red-600">{reqs.error}</p>}
          <DataTable columns={reqCols} rows={reqs.rows} loading={reqs.loading} total={reqs.total} page={rpage} limit={limit} onPage={setRpage} emptyText="No requests" />
        </>
      )}

      <Modal open={modal !== null} title={modal === 'generate' ? 'Generate e-PINs' : 'Issue e-PINs from stock'} onClose={() => setModal(null)}>
        {created ? (
          <div className="space-y-3">
            <p className="text-sm text-gray-700">{created.length} e-PIN{created.length === 1 ? '' : 's'} created.</p>
            <textarea readOnly className="w-full h-40 rounded-lg border border-gray-300 p-3 font-mono text-sm" value={created.join('\n')} />
            <div className="flex justify-end gap-2">
              <CopyButton text={created.join('\n')} label="Copy all" />
              <button type="button" className={primary} onClick={() => setModal(null)}>Done</button>
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <FormField label="Package" id="e-pkg" required>
              <PackageSelect id="e-pkg" value={form.packageId} onChange={set('packageId')} packages={packages} />
            </FormField>
            <FormField label="Quantity" id="e-qty" required>
              <input id="e-qty" type="number" min="1" max="500" className={inputCls} value={form.qty} onChange={set('qty')} />
            </FormField>
            <FormField label={modal === 'issue' ? 'Issue to (member code)' : 'Issue to (member code, optional)'} id="e-mem" required={modal === 'issue'}>
              <input id="e-mem" className={inputCls} placeholder="e.g. MB0000002" value={form.memberCode} onChange={set('memberCode')} />
            </FormField>
            {modal === 'generate' && <p className="text-xs text-gray-500">Leave the member empty to keep the e-PINs in company stock.</p>}
            {formError && <p className="text-sm text-red-600">{formError}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className={ghost} onClick={() => setModal(null)}>Cancel</button>
              <button disabled={saving} className={primary}>{saving ? 'Working…' : modal === 'generate' ? 'Generate' : 'Issue'}</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

/* --------------------------- Distributor --------------------------- */

export function MyEpinsPage() {
  const limit = 20;
  const [tick, setTick] = useState(0);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('ISSUED');
  const pins = useList('/epins', { page, limit, status: status || undefined, t: tick });
  const [rpage, setRpage] = useState(1);
  const reqs = useList('/epins/requests', { page: rpage, limit, t: tick });
  const packages = useOptions('/packages');

  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ packageId: '', qty: 1 });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(e) {
    e.preventDefault();
    const qty = Number(form.qty);
    if (!form.packageId) return setError('Choose a package');
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) return setError('Quantity must be between 1 and 100');
    setSaving(true);
    setError('');
    try {
      await api.post('/epins/requests', { packageId: Number(form.packageId), qty });
      setOpen(false);
      setRpage(1);
      setTick((n) => n + 1);
    } catch (err) {
      setError(apiMessage(err, 'Could not send the request'));
    } finally {
      setSaving(false);
    }
  }

  const pinCols = [
    { key: 'code', label: 'e-PIN', render: (r) => <span className="font-mono tracking-wide">{r.code}</span> },
    { key: 'package_name', label: 'Package' },
    { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
    { key: 'used_by', label: 'Used by' },
    { key: 'issued_at', label: 'Received', render: (r) => when(r.issued_at) },
    { key: 'actions', label: '', render: (r) => r.status === 'ISSUED' && <div className="flex justify-end"><CopyButton text={r.code} /></div> },
  ];
  const reqCols = [
    { key: 'package_name', label: 'Package' },
    { key: 'qty', label: 'Quantity' },
    { key: 'status', label: 'Status', render: (r) => <Pill s={r.status} /> },
    { key: 'created_at', label: 'Requested', render: (r) => when(r.created_at) },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">My e-PINs</h1>
        <button type="button" className={primary} onClick={() => { setForm({ packageId: '', qty: 1 }); setError(''); setOpen(true); }}>Request e-PINs</button>
      </div>

            <div className="sm:w-56">
        <select className={inputCls} aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="ISSUED">Available</option>
          <option value="USED">Used</option>
          <option value="">All</option>
        </select>
      </div>
      {pins.error && <p className="text-sm text-red-600">{pins.error}</p>}
      <DataTable columns={pinCols} rows={pins.rows} loading={pins.loading} total={pins.total} page={page} limit={limit} onPage={setPage} emptyText="No e-PINs here. Request some from the company." />

      <h2 className="text-lg font-semibold pt-2">My requests</h2>
      {reqs.error && <p className="text-sm text-red-600">{reqs.error}</p>}
      <DataTable columns={reqCols} rows={reqs.rows} loading={reqs.loading} total={reqs.total} page={rpage} limit={limit} onPage={setRpage} emptyText="No requests yet" />

      <Modal open={open} title="Request e-PINs" onClose={() => setOpen(false)}>
        <form onSubmit={submit} className="space-y-4">
          <FormField label="Package" id="r-pkg" required>
            <PackageSelect id="r-pkg" value={form.packageId} onChange={(e) => setForm((f) => ({ ...f, packageId: e.target.value }))} packages={packages} />
          </FormField>
          <FormField label="Quantity" id="r-qty" required>
            <input id="r-qty" type="number" min="1" max="100" className={inputCls} value={form.qty} onChange={(e) => setForm((f) => ({ ...f, qty: e.target.value }))} />
          </FormField>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" className={ghost} onClick={() => setOpen(false)}>Cancel</button>
            <button disabled={saving} className={primary}>{saving ? 'Sending…' : 'Send request'}</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}