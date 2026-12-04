import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useSelector } from 'react-redux';
import { api } from '../../api/client.js';
import FormField, { inputCls } from '../../components/FormField.jsx';
import { apiMessage } from '../inventory/useList.js';

const btn = 'h-11 rounded-lg px-5 text-sm font-semibold disabled:opacity-60';
const primary = `${btn} bg-indigo-600 text-white hover:bg-indigo-700`;
const ghost = `${btn} border border-gray-300 bg-white text-gray-700 hover:bg-gray-50`;

function Row({ label, children }) {
  return (
    <div className="flex justify-between gap-4 py-2 text-sm border-b border-[#e5e7eb] last:border-0">
      <span className="text-[#5b6472]">{label}</span>
      <span className="font-medium text-[#111827] text-right">{children}</span>
    </div>
  );
}

export default function JoinForm() {
  const role = useSelector((s) => s.auth.role);
  const isAdmin = role === 'SUPER_ADMIN' || role === 'ADMIN';
  const base = useLocation().pathname.startsWith('/admin') ? '/admin' : '/distributor';
  const [params] = useSearchParams();
  const presetParent = (params.get('parent') || '').toUpperCase();
  const presetPos = ['L', 'R'].includes(params.get('position')) ? params.get('position') : '';

  const blank = () => ({
    sponsorCode: '',
    fullName: '',
    mobile: '',
    email: '',
    password: '',
    packageId: '',
    epinCode: '',
    placement: presetParent ? 'manual' : 'auto',
    parentCode: presetParent,
    position: presetPos || 'L',
  });

  const [form, setForm] = useState(blank());
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null);
  const [packages, setPackages] = useState([]);

  useEffect(() => {
    api.get('/packages', { params: { active: true, limit: 100 } })
      .then((r) => setPackages(r.data.rows))
      .catch(() => setPackages([]));
  }, []);

  const steps = isAdmin
    ? ['Sponsor', 'Details', 'Package', 'Placement', 'Confirm']
    : ['Details', 'Package', 'Placement', 'Confirm'];
  const key = steps[step];
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const pkg = packages.find((p) => String(p.id) === String(form.packageId));

  function validate() {
    if (key === 'Details') {
      if (form.fullName.trim().length < 2) return 'Enter the full name';
      if (!/^\+?\d{10,15}$/.test(form.mobile.trim())) return 'Enter a valid mobile number (10-15 digits)';
      if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) return 'Enter a valid email address';
      if (form.password.length < 6) return 'Password must be at least 6 characters';
    }
    if (key === 'Package' && !isAdmin && form.packageId && !form.epinCode.trim()) {
      return 'Enter an e-PIN for this package';
    }
    if (key === 'Placement' && form.placement === 'manual' && !form.parentCode.trim()) {
      return 'Enter the member code to place under';
    }
    return '';
  }

  function next() {
    const msg = validate();
    if (msg) return setError(msg);
    setError('');
    setStep((s) => s + 1);
  }

  async function submit() {
    setSaving(true);
    setError('');
    const manual = form.placement === 'manual';
    const body = {
      fullName: form.fullName.trim(),
      mobile: form.mobile.trim(),
      email: form.email.trim(),
      password: form.password,
      ...(isAdmin && form.sponsorCode.trim() && { sponsorCode: form.sponsorCode.trim().toUpperCase() }),
      ...(manual && { parentCode: form.parentCode.trim().toUpperCase(), position: form.position }),
      ...(form.packageId && { packageId: Number(form.packageId) }),
      ...(form.packageId && form.epinCode.trim() && { epinCode: form.epinCode.trim().toUpperCase() }),
    };
    try {
      const { data } = await api.post('/members', body);
      setResult(data);
    } catch (e) {
      setError(apiMessage(e, 'Could not register the member'));
    } finally {
      setSaving(false);
    }
  }

  if (result) {
    return (
      <div className="max-w-xl mx-auto rounded-[14px] border border-[#e5e7eb] bg-white p-6 space-y-4">
        <h1 className="text-xl font-semibold text-[#111827]">Member registered</h1>
        <div>
          <Row label="Member code / login ID">{result.memberCode}</Row>
          <Row label="Sponsor">{result.sponsorCode || '—'}</Row>
          <Row label="Placed under">{result.parentCode ? `${result.parentCode} (${result.position === 'L' ? 'Left' : 'Right'})` : 'Top of the tree'}</Row>
        </div>
        <p className="text-sm text-[#5b6472]">Share the member code and the password you set. The member logs in with the code.</p>
        <div className="flex gap-2">
          <button type="button" className={primary} onClick={() => { setResult(null); setForm(blank()); setStep(0); }}>Add another</button>
          <a href={`${base}/network`} className={`${ghost} inline-flex items-center`}>View network</a>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto space-y-4">
      <h1 className="text-2xl font-semibold">Add member</h1>

      <ol className="flex gap-2 text-xs">
        {steps.map((s, i) => (
          <li key={s} className={`flex-1 rounded-lg px-2 py-2 text-center font-medium ${i === step ? 'bg-indigo-600 text-white' : i < step ? 'bg-[#eef2ff] text-indigo-700' : 'bg-gray-100 text-gray-500'}`}>
            {i + 1}. {s}
          </li>
        ))}
      </ol>

      <div className="rounded-[14px] border border-[#e5e7eb] bg-white p-5 space-y-4">
        {key === 'Sponsor' && (
          <FormField label="Sponsor member code" id="j-sponsor">
            <input id="j-sponsor" className={inputCls} value={form.sponsorCode} onChange={set('sponsorCode')} placeholder="e.g. MB0000001" />
            <p className="text-xs text-[#5b6472] mt-1">Leave blank only for the very first member of the company.</p>
          </FormField>
        )}

        {key === 'Details' && (
          <>
            <FormField label="Full name" id="j-name" required>
              <input id="j-name" className={inputCls} value={form.fullName} onChange={set('fullName')} />
            </FormField>
            <FormField label="Mobile" id="j-mobile" required>
              <input id="j-mobile" inputMode="tel" className={inputCls} value={form.mobile} onChange={set('mobile')} />
            </FormField>
            <FormField label="Email" id="j-email" required>
              <input id="j-email" type="email" className={inputCls} value={form.email} onChange={set('email')} />
            </FormField>
            <FormField label="Password" id="j-pass" required>
              <input id="j-pass" type="password" autoComplete="new-password" className={inputCls} value={form.password} onChange={set('password')} />
            </FormField>
          </>
        )}

        {key === 'Package' && (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-[#111827] mb-1">Choose a package</legend>
            {[{ id: '', name: 'No package', price: null, bv: null }, ...packages].map((p) => (
              <label key={p.id || 'none'} className={`flex gap-3 items-center min-h-[44px] rounded-lg border p-3 cursor-pointer ${String(form.packageId) === String(p.id) ? 'border-indigo-600 bg-[#eef2ff]' : 'border-[#e5e7eb]'}`}>
                <input type="radio" name="package" checked={String(form.packageId) === String(p.id)} onChange={() => setForm((f) => ({ ...f, packageId: p.id, epinCode: p.id ? f.epinCode : '' }))} />
                <span className="flex-1">
                  <span className="block text-sm font-medium text-[#111827]">{p.name}</span>
                  {p.price !== null && <span className="block text-xs text-[#5b6472]">₹{Number(p.price).toLocaleString('en-IN')} · {p.bv} BV</span>}
                </span>
              </label>
            ))}
          </fieldset>
        )}

        {key === 'Package' && form.packageId && (
          <FormField label={isAdmin ? 'e-PIN (optional for admin)' : 'e-PIN'} id="j-epin" required={!isAdmin}>
            <input id="j-epin" className={`${inputCls} font-mono uppercase`} value={form.epinCode} onChange={set('epinCode')} placeholder="Paste the e-PIN" />
          </FormField>
        )}

        {key === 'Placement' && (
          <>
            <div className="flex gap-2">
              {[['auto', 'Auto place'], ['manual', 'Choose a spot']].map(([v, l]) => (
                <button key={v} type="button" onClick={() => setForm((f) => ({ ...f, placement: v }))}
                  className={`flex-1 h-11 rounded-lg border text-sm font-medium ${form.placement === v ? 'border-indigo-600 bg-[#eef2ff] text-indigo-700' : 'border-gray-300 text-gray-700'}`}>
                  {l}
                </button>
              ))}
            </div>
            {form.placement === 'auto' ? (
              <p className="text-sm text-[#5b6472]">The member goes to the first free spot under the sponsor, filling the tree level by level.</p>
            ) : (
              <>
                <FormField label="Place under (member code)" id="j-parent" required>
                  <input id="j-parent" className={inputCls} value={form.parentCode} onChange={set('parentCode')} />
                </FormField>
                <FormField label="Side" id="j-pos">
                  <select id="j-pos" className={inputCls} value={form.position} onChange={set('position')}>
                    <option value="L">Left</option>
                    <option value="R">Right</option>
                  </select>
                </FormField>
              </>
            )}
          </>
        )}

        {key === 'Confirm' && (
          <div>
            {isAdmin && <Row label="Sponsor">{form.sponsorCode.trim().toUpperCase() || 'None (first member)'}</Row>}
            <Row label="Name">{form.fullName}</Row>
            <Row label="Mobile">{form.mobile}</Row>
            <Row label="Email">{form.email}</Row>
            <Row label="Package">{pkg?.name || 'None'}</Row>
            {form.packageId && form.epinCode.trim() && <Row label="e-PIN">{form.epinCode.trim().toUpperCase()}</Row>}
            <Row label="Placement">
              {form.placement === 'auto' ? 'Auto' : `Under ${form.parentCode.trim().toUpperCase()} (${form.position === 'L' ? 'Left' : 'Right'})`}
            </Row>
          </div>
        )}

        {error && <p className="text-sm text-red-600">{error}</p>}

        <div className="flex justify-between pt-2">
          <button type="button" className={ghost} disabled={step === 0 || saving} onClick={() => { setError(''); setStep((s) => s - 1); }}>Back</button>
          {key === 'Confirm' ? (
            <button type="button" className={primary} disabled={saving} onClick={submit}>{saving ? 'Registering…' : 'Register member'}</button>
          ) : (
            <button type="button" className={primary} onClick={next}>Next</button>
          )}
        </div>
      </div>
    </div>
  );
}