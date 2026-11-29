import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import AppearanceMenu from '@/components/layout/AppearanceMenu';
import { Wordmark } from '@/components/brand/Brand';
import { EmptyState, Field, Heading, IconButton, Panel, Select, Spinner, Tag, TextLink } from '@/components/ui';
import { Grain } from '@/components/ui/Stage';
import CertificateList, { LinkActions } from '@/components/certificates/CertificateList';
import { publicCertificatesAPI } from '@/services/certificates.api';

/**
 * The public Certificates page (docs/participation-certificates-plan.md §2A.4):
 * pick the competition, narrow by team / gender / age group / apparatus or a
 * name, then View or Download — one at a time or as a ZIP. The QR poster at
 * the venue opens this page with the meet chosen (`?c=<code>`), and a coach's
 * email link adds their team (`&team=<id>`).
 *
 * Downloads are plain links to the API, so a phone's own browser deals with
 * the PDF. Only certificates already issued (score published) appear.
 */

const dates = (m) => {
  if (!m?.startDate) return '';
  const f = (d) => new Date(d).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  return m.endDate && new Date(m.endDate).toDateString() !== new Date(m.startDate).toDateString()
    ? `${f(m.startDate)} – ${f(m.endDate)}` : f(m.startDate);
};

export default function PublicCertificates() {
  const [params, setParams] = useSearchParams();
  const code = params.get('c') || '';
  const [meets, setMeets] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    document.title = 'Participation Certificates · Mallakhamb Competition';
    publicCertificatesAPI.competitions()
      .then((res) => setMeets(res.data?.data || []))
      .catch(() => setError('Could not load competitions. Check your connection and try again.'));
  }, []);

  // One meet with certificates and none chosen: open it.
  useEffect(() => {
    if (!code && meets?.length === 1) setParams({ c: meets[0].code }, { replace: true });
  }, [code, meets, setParams]);

  const meet = useMemo(() => (meets || []).find((m) => m.code === code) || null, [meets, code]);
  const initialFilters = useMemo(() => ({
    team: params.get('team') || '',
    gender: params.get('gender') || '',
    ageGroup: params.get('age') || '',
    apparatus: params.get('app') || '',
    q: params.get('q') || '',
  }), [code]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(async (p) => (await publicCertificatesAPI.list({ c: code, ...p })).data.data, [code]);

  const keepInUrl = useCallback((p) => {
    const next = { c: code };
    if (p.team) next.team = p.team;
    if (p.gender) next.gender = p.gender;
    if (p.ageGroup) next.age = p.ageGroup;
    if (p.apparatus) next.app = p.apparatus;
    if (p.q) next.q = p.q;
    setParams(next, { replace: true });
  }, [code, setParams]);

  const zip = useCallback(async (p) => {
    window.location.href = publicCertificatesAPI.zipUrl({ c: code, ...p });
  }, [code]);

  return (
    <div className="min-h-dvh relative bg-bg text-fg">
      <Grain />
      <header className="shell-header">
        <div className="shell-header__bar max-w-5xl">
          <div className="shell-header__brand">
            <IconButton as={Link} to="/" label="Back to Home" icon={ArrowLeft} variant="ghost" />
            <Wordmark />
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <AppearanceMenu />
          </div>
        </div>
      </header>

      <main className="relative z-10 max-w-5xl mx-auto px-[var(--pad)] py-8 space-y-6" id="main-content">
        <div className="grid justify-items-start gap-3 py-2">
          <Tag tone="accent">Certificates</Tag>
          <Heading level={1} step="display-xl" sting>Participation Certificates</Heading>
          <p className="type-body text-fg-muted m-0 max-w-xl">
            Pick the competition, then your team or your name. Certificates appear here as scores are published.
          </p>
        </div>

        <Panel>
          {error && <EmptyState tag="Could not load">{error}</EmptyState>}
          {!error && !meets && <Spinner label="Loading competitions" />}
          {!error && meets && meets.length === 0 && (
            <EmptyState tag="No certificates yet">
              No competition has participation certificates yet. <TextLink as={Link} to="/scores">See live scores</TextLink>
            </EmptyState>
          )}
          {!error && meets && meets.length > 0 && (
            <Field label="Competition">
              <Select
                value={code}
                aria-label="Competition"
                onChange={(e) => setParams(e.target.value ? { c: e.target.value } : {}, { replace: false })}
              >
                <option value="">Choose a competition</option>
                {meets.map((m) => (
                  <option key={m.code} value={m.code}>{m.name} · {m.place} · {dates(m)}</option>
                ))}
              </Select>
            </Field>
          )}
          {code && meets && !meet && (
            <EmptyState tag="Not found">That competition has no certificates here. Pick one from the list.</EmptyState>
          )}
        </Panel>

        {meet && (
          <Panel>
            <div className="grid gap-1 mb-4">
              <Heading level={2} step="display-s">{meet.name}</Heading>
              <p className="type-caption text-fg-muted m-0">{meet.place} · {dates(meet)}</p>
            </div>
            <CertificateList
              key={meet.code}
              load={load}
              initialFilters={initialFilters}
              onFiltersChange={keepInUrl}
              onZip={zip}
              renderActions={(item) => (
                <LinkActions
                  name={item.name}
                  viewHref={publicCertificatesAPI.viewUrl(item.id)}
                  downloadHref={publicCertificatesAPI.downloadUrl(item.id)}
                />
              )}
            />
          </Panel>
        )}
      </main>
    </div>
  );
}
