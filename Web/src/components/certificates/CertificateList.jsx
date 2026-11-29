import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Download, Eye, FileArchive, X } from 'lucide-react';
import { Button, EmptyState, Field, SearchField, Select, Spinner, StatusTag, Tag } from '@/components/ui';

/**
 * The certificate list with its filters (docs/participation-certificates-plan.md
 * §2A.4), shared by the public Certificates page, the coach's Certificates
 * page and the admin board.
 *
 * Filters (all optional): team, gender, age group, apparatus, name. Only values
 * that have certificates are offered, read off the server's `filters` block.
 *
 * `load(params)` → `{ items, total, page, pageSize, filters }`.
 * `renderActions(item)` draws each card's buttons (View / Download, plus
 * Revoke / Correct on the board). `onZip(params, count)` downloads the
 * current filter as a ZIP; omitted = no ZIP button.
 */

const EMPTY = { team: '', gender: '', ageGroup: '', apparatus: '', q: '' };
const ZIP_MAX = 200;
const short = (a) => String(a || '').replace(' Mallakhamb', '');

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function CertificateList({
  load, renderActions, onZip = null, reloadKey = 0, initialFilters = null, onFiltersChange = null,
  hideTeamFilter = false, emptyText = 'No certificates yet. They appear here as scores are published.', showStatus = false,
}) {
  const [filters, setFilters] = useState({ ...EMPTY, ...(initialFilters || {}) });
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [zipping, setZipping] = useState(false);
  const q = useDebounced(filters.q, 300);
  const seq = useRef(0);

  const params = useMemo(() => ({
    team: filters.team || undefined,
    gender: filters.gender || undefined,
    ageGroup: filters.ageGroup || undefined,
    apparatus: filters.apparatus || undefined,
    q: q.trim() || undefined,
  }), [filters.team, filters.gender, filters.ageGroup, filters.apparatus, q]);

  useEffect(() => { onFiltersChange?.(params); }, [params]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPage(1); }, [params]);

  const fetchPage = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const result = await load({ ...params, page });
      if (mine === seq.current) setData(result);
    } catch (e) {
      if (mine === seq.current) setError(e?.response?.data?.error?.message || e?.message || 'Could not load certificates');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [load, params, page]);

  useEffect(() => { fetchPage(); }, [fetchPage, reloadKey]);

  const set = (key) => (e) => setFilters((f) => ({ ...f, [key]: e.target.value }));
  const anyFilter = Object.values(filters).some(Boolean);
  const options = data?.filters || { teams: [], genders: [], ageGroups: [], apparatus: [] };
  const total = data?.total || 0;
  const pages = data ? Math.max(1, Math.ceil(total / (data.pageSize || 100))) : 1;

  const zip = async () => {
    if (!onZip) return;
    setZipping(true);
    try {
      await onZip(params, total);
    } finally {
      setZipping(false);
    }
  };

  return (
    <div className="grid gap-4" data-testid="certificate-list">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {!hideTeamFilter && (options.teams.length > 1 || filters.team) && (
          <Field label="Team">
            <Select value={filters.team} onChange={set('team')} aria-label="Team">
              <option value="">All teams</option>
              {options.teams.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.count})</option>)}
            </Select>
          </Field>
        )}
        <Field label="Gender">
          <Select value={filters.gender} onChange={set('gender')} aria-label="Gender">
            <option value="">Boys and girls</option>
            {options.genders.map((g) => <option key={g} value={g}>{g === 'Male' ? 'Boys' : 'Girls'}</option>)}
          </Select>
        </Field>
        <Field label="Age group">
          <Select value={filters.ageGroup} onChange={set('ageGroup')} aria-label="Age group">
            <option value="">All age groups</option>
            {options.ageGroups.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </Select>
        </Field>
        <Field label="Apparatus">
          <Select value={filters.apparatus} onChange={set('apparatus')} aria-label="Apparatus">
            <option value="">All apparatus</option>
            {options.apparatus.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </Select>
        </Field>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <SearchField
          className="flex-1 min-w-56"
          value={filters.q}
          onChange={(v) => setFilters((f) => ({ ...f, q: v }))}
          placeholder="Search by name"
          label="Search by name"
        />
        {anyFilter && (
          <Button variant="ghost" size="sm" icon={X} onClick={() => setFilters({ ...EMPTY })}>Clear filters</Button>
        )}
        {onZip && total > 0 && (
          <Button
            variant="line"
            size="sm"
            icon={FileArchive}
            loading={zipping}
            disabled={total > ZIP_MAX}
            onClick={zip}
            title={total > ZIP_MAX ? `Narrow the filter to ${ZIP_MAX} or fewer` : undefined}
          >
            Download all ({total}) as ZIP
          </Button>
        )}
      </div>
      {onZip && total > ZIP_MAX && (
        <p className="type-caption text-fg-muted m-0">A ZIP holds up to {ZIP_MAX} certificates. Pick a team to download theirs.</p>
      )}

      {loading && !data && <Spinner label="Loading certificates" />}
      {error && <EmptyState tag="Could not load">{error}</EmptyState>}

      {data && !error && (
        <>
          <p className="type-caption text-fg-muted m-0" aria-live="polite">
            {total === 0 ? 'No certificates' : `${total} certificate${total === 1 ? '' : 's'}`}
            {loading ? ' · updating…' : ''}
          </p>
          {total === 0 ? (
            <EmptyState tag={anyFilter ? 'Nothing matches' : 'No certificates yet'}>
              {anyFilter ? 'Nothing matches these filters.' : emptyText}
            </EmptyState>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 list-none m-0 p-0" data-testid="certificate-cards">
              {data.items.map((item) => (
                <li key={item.id} className="ui-panel grid gap-2 p-4" data-testid="certificate-card">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="type-body font-semibold m-0 break-words">{item.name}</p>
                      <p className="type-caption text-fg-muted m-0 break-words">{item.team}</p>
                    </div>
                    {showStatus && item.status === 'revoked' && <StatusTag status="danger">Revoked</StatusTag>}
                    {showStatus && item.dryRun && <StatusTag status="warning">Dry run</StatusTag>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Tag>{item.gender === 'Male' ? 'Boys' : item.gender === 'Female' ? 'Girls' : item.gender}</Tag>
                    {item.ageGroupLabel && <Tag>{item.ageGroupLabel}</Tag>}
                    {item.apparatus.map((a) => <Tag key={a} tone="accent">{short(a)}</Tag>)}
                  </div>
                  {showStatus && (
                    <p className="type-caption text-fg-muted m-0">
                      {item.number} · downloaded {item.downloads}×{item.revokedReason ? ` · ${item.revokedReason}` : ''}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">{renderActions(item)}</div>
                </li>
              ))}
            </ul>
          )}
          {pages > 1 && (
            <div className="flex items-center gap-3">
              <Button variant="line" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
              <span className="type-caption">Page {page} of {pages}</span>
              <Button variant="line" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

CertificateList.propTypes = {
  load: PropTypes.func.isRequired,
  renderActions: PropTypes.func.isRequired,
  onZip: PropTypes.func,
  reloadKey: PropTypes.number,
  initialFilters: PropTypes.object,
  onFiltersChange: PropTypes.func,
  hideTeamFilter: PropTypes.bool,
  emptyText: PropTypes.string,
  showStatus: PropTypes.bool,
};

/** View + Download as plain links (public page). */
export const LinkActions = ({ viewHref, downloadHref, name }) => (
  <>
    <Button as="a" href={viewHref} target="_blank" rel="noopener" size="sm" variant="line" icon={Eye} aria-label={`View certificate of ${name}`}>View</Button>
    <Button as="a" href={downloadHref} size="sm" icon={Download} aria-label={`Download certificate of ${name}`}>Download</Button>
  </>
);
LinkActions.propTypes = { viewHref: PropTypes.string.isRequired, downloadHref: PropTypes.string.isRequired, name: PropTypes.string };
