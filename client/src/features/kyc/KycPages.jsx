import { useEffect, useState } from 'react';
import { api } from '../../api/client.js';
import DataTable from '../../components/DataTable.jsx';
import Modal from '../../components/Modal.jsx';
import FormField, { inputCls } from '../../components/FormField.jsx';
import { apiMessage, useList } from '../inventory/useList.js';

const btn = 'h-11 rounded-lg px-5 text-sm font-semibold disabled:opacity-60';
const primary = `${btn} bg-indigo-600 text-white hover:bg-indigo-700`;
const ghost = `${btn} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50`;
const small = 'h-9 px-3 rounded-lg border border-gray-300 text-sm hover:bg-gray-50 disabled:opacity-50';

const DOCS = [
  { type: 'PAN', label: 'PAN card', hint: 'PNG, JPG or PDF, up to 2 MB' },
  { type: 'AADHAAR', label: 'Aadhaar card', hint: 'Front and back in one file. PNG, JPG or PDF, up to 2 MB' },
  { type: 'BANK_PROOF', label: 'Bank proof', hint: 'Cancelled cheque or passbook first page. PNG, JPG or PDF, up to 2 MB' },
];
const PILL = {
  PENDING: 'bg-[#fef3c7] text-[#92400e]',
  APPROVED: 'bg-[#dcfce7] text-[#166534]',
  REJECTED: 'bg-[#fee2e2] text-[#991b1b]',
  NONE: 'bg-gray-200 text-gray-700',
};
const NAME = { PENDING: 'Under review', APPROVED: 'Approved', REJECTED: 'Rejected', NONE: 'Not uploaded' };
const Pill = ({ s }) => <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${PILL[s]}`}>{NAME[s]}</span>;
const when = (d) => (d ? new Date(d).toLocaleDateString() : '—');

// documents are private: fetch with the login token, then open the file in a new tab
async function viewDocument(id, onError) {
  const w = window.open('', '_blank'); // opened first so the popup blocker allows it
  try {
    const { data } = await api.get(`/kyc/documents/${id}/file`, { responseType: 'blob' });
    const url = URL.createObjectURL(data);
    if (w) w.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    if (w) w.close();
    onError('Could not open the document');
  }
}

/* ----------------------------- Member ----------------------------- */

function DocCard({ spec, doc, onDone }) {
  const [file, setFile] = useState(null);
  const [pan, setPan] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const status = doc?.status || 'NONE';

  async function upload(e) {
    e.preventDefault();
    if (!file) return setError('Choose a file');
    if (spec.type === 'PAN' && !pan.trim()) return setError('Enter the PAN number');
    const fd = new FormData();
    fd.append('docType', spec.type);
    if (spec.type === 'PAN') fd.append('docNumber', pan.trim());
    fd.append('file', file);
    setBusy(true);
    setError('');
    try {
      await api.post('/kyc/documents', fd);
      setFile(null);
      setPan('');
      e.target.reset();
      onDone();
    } catch (err) {
      setError(apiMessage(err, 'Could not upload'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-[14px] border border-[#e5e7eb] bg-white p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-[#111827]">{spec.label}</p>
          <p className="text-xs text-[#5b6472]">{spec.hint}</p>
        </div>
        <Pill s={status} />
      </div>
      {status === 'REJECTED' && doc.remarks && <p className="text-sm text-[#991b1b] bg-[#fee2e2] rounded-lg p-2">Rejected: {doc.remarks}</p>}
      {doc && <div><button type="button" className={small} onClick={() => viewDocument(doc.id, setError)}>View uploaded file</button></div>}
      {status !== 'APPROVED' && (
        <form onSubmit={upload} className="space-y-2">
          {spec.type === 'PAN' && (
            <input className={`${inputCls} font-mono uppercase`} placeholder="PAN number, e.g. ABCDE1234F" aria-label="PAN number" maxLength={10} value={pan} onChange={(e) => setPan(e.target.value)} />
          )}
          <input type="file" accept=".png,.jpg,.jpeg,.pdf" aria-label={`${spec.label} file`} className="block w-full text-sm" onChange={(e) => setFile(e.target.files[0] || null)} />
          <button disabled={busy} className={primary}>{busy ? 'Uploading…' : doc ? 'Upload again' : 'Upload'}</button>
        </form>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

export function MyKycPage() {
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [tick, setTick] = useState(0);
  const [bank, setBank] = useState({ account_name: '', account_no: '', ifsc: '', bank_name: '', branch: '' });
  const [bankMsg, setBankMsg] = useState({ type: '', text: '' });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/kyc/me')
      .then((r) => {
        setData(r.data);
        if (r.data.bank) setBank({ branch: '', ...r.data.bank });
      })
      .catch((e) => setLoadError(apiMessage(e, 'Could not load your KYC')));
  }, [tick]);

  const set = (k) => (e) => setBank((b) => ({ ...b, [k]: e.target.value }));

  async function saveBank(e) {
    e.preventDefault();
    setSaving(true);
    setBankMsg({ type: '', text: '' });
    try {
      await api.put('/kyc/bank', { ...bank, ifsc: bank.ifsc.toUpperCase(), branch: bank.branch || undefined });
      setBankMsg({ type: 'ok', text: 'Bank details saved' });
      setTick((n) => n + 1);
    } catch (err) {
      setBankMsg({ type: 'err', text: apiMessage(err, 'Could not save bank details') });
    } finally {
      setSaving(false);
    }
  }

  if (loadError) return <p className="text-sm text-red-600">{loadError}</p>;
  if (!data) return <p className="text-sm text-gray-500">Loading…</p>;
  const locked = data.status === 'APPROVED';
  const banner = {
    APPROVED: ['bg-[#dcfce7] text-[#166534]', 'Your KYC is approved. You are eligible for payouts.'],
    REJECTED: ['bg-[#fee2e2] text-[#991b1b]', 'One or more documents were rejected. Fix them below and upload again.'],
    PENDING: ['bg-[#fef3c7] text-[#92400e]', 'Upload all three documents and save your bank details. Payouts need an approved KYC.'],
  }[data.status];

  return (
    <div className="space-y-4 max-w-3xl">
      <h1 className="text-2xl font-semibold">My KYC</h1>
      <p className={`rounded-lg p-3 text-sm font-medium ${banner[0]}`}>{banner[1]}</p>

      <div className="grid gap-3 md:grid-cols-3">
        {DOCS.map((s) => (
          <DocCard key={s.type} spec={s} doc={data.documents.find((d) => d.doc_type === s.type)} onDone={() => setTick((n) => n + 1)} />
        ))}
      </div>

      <form onSubmit={saveBank} className="rounded-[14px] border border-[#e5e7eb] bg-white p-4 space-y-3">
        <h2 className="font-semibold text-[#111827]">Bank details</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Account holder name" id="b-name" required><input id="b-name" className={inputCls} disabled={locked} value={bank.account_name} onChange={set('account_name')} /></FormField>
          <FormField label="Account number" id="b-no" required><input id="b-no" inputMode="numeric" className={inputCls} disabled={locked} value={bank.account_no} onChange={set('account_no')} /></FormField>
          <FormField label="IFSC code" id="b-ifsc" required><input id="b-ifsc" className={`${inputCls} uppercase`} maxLength={11} disabled={locked} value={bank.ifsc} onChange={set('ifsc')} /></FormField>
          <FormField label="Bank name" id="b-bank" required><input id="b-bank" className={inputCls} disabled={locked} value={bank.bank_name} onChange={set('bank_name')} /></FormField>
          <FormField label="Branch" id="b-branch"><input id="b-branch" className={inputCls} disabled={locked} value={bank.branch || ''} onChange={set('branch')} /></FormField>
        </div>
        {bankMsg.text && <p className={`text-sm ${bankMsg.type === 'ok' ? 'text-green-700' : 'text-red-600'}`}>{bankMsg.text}</p>}
        {!locked && <button disabled={saving} className={primary}>{saving ? 'Saving…' : 'Save bank details'}</button>}
      </form>
    </div>
  );
}

/* ------------------------------ Admin ------------------------------ */

function ReviewModal({ memberId, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [tick, setTick] = useState(0);
  const [error, setError] = useState('');
  const [rejecting, setRejecting] = useState(null); // document id
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!memberId) return;
    setData(null);
    api.get(`/kyc/members/${memberId}`).then((r) => setData(r.data)).catch((e) => setError(apiMessage(e, 'Could not load')));
  }, [memberId, tick]);

  async function decide(id, approve) {
    if (!approve && reason.trim().length < 3) return setError('Enter the reason for rejecting');
    setBusy(true);
    setError('');
    try {
      await api.post(`/kyc/documents/${id}/${approve ? 'approve' : 'reject'}`, approve ? {} : { remarks: reason.trim() });
      setRejecting(null);
      setReason('');
      setTick((n) => n + 1);
      onChanged();
    } catch (e) {
      setError(apiMessage(e, 'Could not save the decision'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={!!memberId} title={data ? `${data.member.full_name} (${data.member.member_code})` : 'KYC review'} onClose={onClose}>
      {!data ? <p className="text-sm text-gray-500">{error || 'Loading…'}</p> : (
        <div className="space-y-4">
          <p className="text-sm">Overall status: <Pill s={data.member.kyc_status} /></p>
          {DOCS.map((s) => {
            const d = data.documents.find((x) => x.doc_type === s.type);
            return (
              <div key={s.type} className="rounded-lg border border-[#e5e7eb] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-medium text-sm">{s.label}</p>
                  <Pill s={d?.status || 'NONE'} />
                </div>
                {d?.doc_number && <p className="text-sm font-mono">{d.doc_number}</p>}
                {d?.status === 'REJECTED' && d.remarks && <p className="text-xs text-[#991b1b]">Reason: {d.remarks}</p>}
                {d && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={small} onClick={() => viewDocument(d.id, setError)}>View file</button>
                    {d.status === 'PENDING' && (
                      <>
                        <button type="button" disabled={busy} className={small} onClick={() => decide(d.id, true)}>Approve</button>
                        <button type="button" disabled={busy} className={small} onClick={() => { setRejecting(d.id); setError(''); }}>Reject</button>
                      </>
                    )}
                  </div>
                )}
                {rejecting === d?.id && (
                  <div className="space-y-2">
                    <input className={inputCls} placeholder="Reason for rejecting" aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
                    <div className="flex gap-2">
                      <button type="button" disabled={busy} className={small} onClick={() => decide(d.id, false)}>Confirm reject</button>
                      <button type="button" className={small} onClick={() => setRejecting(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          <div className="rounded-lg border border-[#e5e7eb] p-3 text-sm">
            <p className="font-medium mb-1">Bank details</p>
            {data.bank ? (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                <dt className="text-[#5b6472]">Account holder</dt><dd>{data.bank.account_name}</dd>
                <dt className="text-[#5b6472]">Account number</dt><dd className="font-mono">{data.bank.account_no}</dd>
                <dt className="text-[#5b6472]">IFSC</dt><dd className="font-mono">{data.bank.ifsc}</dd>
                <dt className="text-[#5b6472]">Bank</dt><dd>{data.bank.bank_name}{data.bank.branch ? `, ${data.bank.branch}` : ''}</dd>
              </dl>
            ) : <p className="text-[#5b6472]">Not saved yet</p>}
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <div className="flex justify-end"><button type="button" className={ghost} onClick={onClose}>Close</button></div>
        </div>
      )}
    </Modal>
  );
}

export function KycReviewPage() {
  const limit = 20;
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('PENDING');
  const [q, setQ] = useState('');
  const [tick, setTick] = useState(0);
  const list = useList('/kyc/submissions', { page, limit, q, status: status || undefined, t: tick });
  const [open, setOpen] = useState(null);

  const cols = [
    { key: 'member_code', label: 'Member', render: (r) => <span>{r.full_name}<span className="block text-xs text-gray-500">{r.member_code}</span></span> },
    { key: 'kyc_status', label: 'KYC', render: (r) => <Pill s={r.kyc_status} /> },
    { key: 'pending_docs', label: 'Documents to review' },
    { key: 'last_submitted', label: 'Last submitted', render: (r) => when(r.last_submitted) },
    { key: 'actions', label: '', render: (r) => <div className="flex justify-end"><button type="button" className={small} onClick={() => setOpen(r.id)}>Review</button></div> },
  ];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">KYC Review</h1>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <input className={inputCls} placeholder="Search name or member code" aria-label="Search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className={inputCls} aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="PENDING">Pending</option>
          <option value="APPROVED">Approved</option>
          <option value="REJECTED">Rejected</option>
          <option value="">All</option>
        </select>
      </div>
      {list.error && <p className="text-sm text-red-600">{list.error}</p>}
      <DataTable columns={cols} rows={list.rows} loading={list.loading} total={list.total} page={page} limit={limit} onPage={setPage} emptyText="No KYC submissions here" />
      <ReviewModal memberId={open} onClose={() => setOpen(null)} onChanged={() => setTick((n) => n + 1)} />
    </div>
  );
}