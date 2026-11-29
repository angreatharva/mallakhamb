import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Download, Eye, Link2 } from 'lucide-react';
import { AppHeader } from '@/components/shell';
import { Button, EmptyState, Field, Heading, Panel, Select, Spinner, Tag } from '@/components/ui';
import CertificateList from '@/components/certificates/CertificateList';
import { blobErrorMessage, coachCertificatesAPI, fileNameOf, openBlob, saveBlob } from '@/services/certificates.api';
import { useAuth } from '@/contexts/AuthContext';
import { secureStorage } from '@/utils/auth/secureStorage';

/**
 * The coach's Certificates page (docs/participation-certificates-plan.md §2A.4):
 * the participation certificates of their own team(s), every meet, with the
 * same filters as the public page. Signed-in downloads go through the API
 * client (blobs), so they work whatever the coach's session cookie situation.
 */
export default function CoachCertificates() {
  const navigate = useNavigate();
  const { logout } = useAuth();
  const [user] = useState(() => {
    try { return JSON.parse(secureStorage.getItem('coach_user') || 'null'); } catch { return null; }
  });
  const [meets, setMeets] = useState(null);
  const [competition, setCompetition] = useState('');
  const [publicUrl, setPublicUrl] = useState(null);

  useEffect(() => {
    document.title = 'Certificates · Coach · Mallakhamb Competition';
    coachCertificatesAPI.competitions()
      .then((res) => {
        const list = res.data?.data || [];
        setMeets(list);
        if (list.length) setCompetition(list[0].competitionId);
      })
      .catch(() => { setMeets([]); toast.error('Could not load your certificates'); });
  }, []);

  const load = useCallback(async (p) => {
    const res = await coachCertificatesAPI.list({ competition, ...p });
    setPublicUrl(res.data?.data?.publicUrl || null);
    return res.data.data;
  }, [competition]);

  const view = async (item) => {
    try {
      const res = await coachCertificatesAPI.pdf(item.id);
      openBlob(res.data, `Certificate - ${item.name}.pdf`);
    } catch (e) {
      toast.error(await blobErrorMessage(e, 'Could not open the certificate'));
    }
  };
  const download = async (item) => {
    try {
      const res = await coachCertificatesAPI.pdf(item.id, true);
      saveBlob(res.data, fileNameOf(res, `Certificate - ${item.name}.pdf`));
    } catch (e) {
      toast.error(await blobErrorMessage(e, 'Could not download the certificate'));
    }
  };
  const zip = async (p) => {
    try {
      const res = await coachCertificatesAPI.zip({ competition, ...p });
      saveBlob(res.data, fileNameOf(res, 'Certificates.zip'));
    } catch (e) {
      toast.error(await blobErrorMessage(e, 'Could not make the ZIP'));
    }
  };
  const copyLink = async () => {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      toast.success('Link copied. Share it with your players\' parents.');
    } catch {
      toast(publicUrl);
    }
  };

  const handleLogout = async () => {
    await logout(navigate);
  };

  return (
    <div className="min-h-screen bg-bg text-fg">
      <AppHeader
        fixed
        role="coach"
        segment={user ? (user.firstName || user.name) : null}
        nav={[{ to: '/coach/dashboard', label: 'Team' }, { to: '/coach/certificates', label: 'Certificates' }]}
        onLogout={handleLogout}
      />
      <main className="max-w-5xl mx-auto px-[var(--pad)] py-10 pt-24 grid gap-6">
        <div className="grid justify-items-start gap-3">
          <Tag tone="accent">Certificates</Tag>
          <Heading level={1} step="display-l" sting>Participation Certificates</Heading>
          <p className="type-body text-fg-muted m-0 max-w-xl">
            Your players&apos; certificates, as their scores are published. Download them one by one or all at once.
          </p>
        </div>
        <Panel>
          {!meets && <Spinner label="Loading" />}
          {meets && meets.length === 0 && (
            <EmptyState tag="No certificates yet">
              Certificates appear here once your players&apos; scores are published at a competition that gives them.
            </EmptyState>
          )}
          {meets && meets.length > 0 && (
            <div className="grid gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <Field label="Competition" className="flex-1 min-w-64">
                  <Select value={competition} onChange={(e) => setCompetition(e.target.value)} aria-label="Competition">
                    {meets.map((m) => <option key={m.competitionId} value={m.competitionId}>{m.name} · {m.place}</option>)}
                  </Select>
                </Field>
                {publicUrl && <Button variant="line" size="sm" icon={Link2} onClick={copyLink}>Copy public link</Button>}
              </div>
              {competition && (
                <CertificateList
                  key={competition}
                  load={load}
                  onZip={zip}
                  renderActions={(item) => (
                    <>
                      <Button size="sm" variant="line" icon={Eye} onClick={() => view(item)} aria-label={`View certificate of ${item.name}`}>View</Button>
                      <Button size="sm" icon={Download} onClick={() => download(item)} aria-label={`Download certificate of ${item.name}`}>Download</Button>
                    </>
                  )}
                />
              )}
            </div>
          )}
        </Panel>
      </main>
    </div>
  );
}
