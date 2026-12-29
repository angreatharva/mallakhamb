import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Send } from 'lucide-react';
import AppearanceMenu from '@/components/layout/AppearanceMenu';
import { Wordmark } from '@/components/brand/Brand';
import CompetitionFormFields from '@/components/competition/CompetitionFormFields';
import { Button, Field, Heading, IconButton, Input, Notice, Panel, Tag, Textarea } from '@/components/ui';
import { Grain } from '@/components/ui/Stage';
import { publicAPI } from '@/services/public/public.api';
import { sendCompetitionRequest } from '@/services/public/competition-request.api';
import { blankCompetitionForm, competitionFormError, competitionPayload } from '@/utils/competition/competitionForm';
import { placesOf } from '@/utils/competition/nearby';

/**
 * "Host a competition": an organiser asks to run their meet here, with the same
 * details as the Super Admin's Create Competition (docs/competition-requests-plan.md).
 * Approving the request creates the meet from exactly what is sent.
 */

const BLANK_REQUESTER = { name: '', organisation: '', email: '', phone: '', message: '' };
const INVITE_ONLY = ['state', 'national', 'international'];

const formError = (requester, form) => {
  if (!requester.name.trim()) return 'Enter your name';
  if (!requester.organisation.trim()) return 'Enter your club or organisation';
  if (!/^\S+@\S+\.\S+$/.test(requester.email.trim())) return 'Enter a valid email address';
  const digits = requester.phone.replace(/\D/g, '').length;
  if (digits < 10 || digits > 15) return 'Enter a phone number with 10 to 15 digits';
  if (form.name.trim().length < 3) return 'Enter the competition name (at least 3 characters)';
  if (form.place.trim().length < 2) return 'Enter the place';
  if (!form.startDate || !form.endDate) return 'Enter the start and end dates';
  if (new Date(form.startDate) <= new Date()) return 'The start date must be in the future';
  if (form.endDate < form.startDate) return 'The end date cannot be before the start date';
  return competitionFormError(form);
};

const HostCompetition = () => {
  const [requester, setRequester] = useState(BLANK_REQUESTER);
  const [form, setForm] = useState(blankCompetitionForm);
  const [website, setWebsite] = useState('');
  const [places, setPlaces] = useState([]);
  const [error, setError] = useState(null);
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState(null);

  useEffect(() => {
    document.title = 'Host a competition · Mallakhamb Competition';
    // Suggestions for the Place field only; the form works without them.
    publicAPI.getCompetitions().then((r) => setPlaces(placesOf(r.data?.data || []))).catch(() => {});
    return () => { document.title = 'Mallakhamb Competition'; };
  }, []);

  useEffect(() => { if (sentTo) window.scrollTo(0, 0); }, [sentTo]);

  const set = (key) => (e) => setRequester((prev) => ({ ...prev, [key]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    const problem = formError(requester, form);
    setError(problem);
    if (problem) return;
    setSending(true);
    try {
      await sendCompetitionRequest({ requester, competition: competitionPayload(form), website });
      setSentTo(requester.email.trim());
    } catch (err) {
      setError(err.response?.data?.error?.message || err.response?.data?.message
        || 'The request could not be sent. Check your connection and try again; nothing you typed is lost.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="min-h-dvh relative bg-bg text-fg">
      <Grain />
      <header className="shell-header">
        <div className="shell-header__bar max-w-3xl">
          <div className="shell-header__brand">
            <IconButton as={Link} to="/" label="Back to Home" icon={ArrowLeft} variant="ghost" />
            <Wordmark />
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <AppearanceMenu />
          </div>
        </div>
      </header>

      <main className="relative z-10 max-w-3xl mx-auto px-[var(--pad)] py-8 space-y-6" id="main-content">
        <div className="grid justify-items-start gap-3 py-2">
          <Tag tone="accent">Organisers</Tag>
          <Heading level={1} step="display-xl">Host a competition</Heading>
          {!sentTo && (
            <p className="type-body text-fg-muted m-0 max-w-xl">
              Send us the details of your Mallakhamb competition. We check every request, and once it is
              approved the competition is set up here with the details you enter below.
            </p>
          )}
        </div>

        {sentTo ? (
          <Panel>
            <div className="grid gap-4 justify-items-start" role="status">
              <Heading level={2} step="display-m">Request sent</Heading>
              <p className="type-body m-0 break-words">
                We have your request for <strong>{form.name}</strong>. We may call you to confirm the details,
                and will reply to <strong className="break-all">{sentTo}</strong>.
              </p>
              <Button as={Link} to="/">Back to Home</Button>
            </div>
          </Panel>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-6">
            <Panel>
              <div className="grid gap-4">
                <Heading level={2} step="display-m">Your details</Heading>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                  <Field label="Your name" required>
                    <Input value={requester.name} onChange={set('name')} autoComplete="name" maxLength={100} />
                  </Field>
                  <Field label="Club or organisation" required>
                    <Input value={requester.organisation} onChange={set('organisation')} autoComplete="organization" maxLength={150} />
                  </Field>
                  <Field label="Email" required help="We reply here, and it becomes your Admin sign-in if approved.">
                    <Input type="email" value={requester.email} onChange={set('email')} autoComplete="email" maxLength={254} />
                  </Field>
                  <Field label="Phone" required help="We may call to confirm the request.">
                    <Input type="tel" value={requester.phone} onChange={set('phone')} autoComplete="tel" maxLength={30} />
                  </Field>
                </div>
                <Field label="Message (optional)">
                  <Textarea rows={3} value={requester.message} onChange={set('message')} maxLength={1000} />
                </Field>
                {/* No person sees or reaches this field; bots fill it. */}
                <input type="text" name="website" value={website} onChange={(e) => setWebsite(e.target.value)}
                  className="hidden" tabIndex={-1} autoComplete="off" aria-hidden="true" />
              </div>
            </Panel>

            <Panel>
              <div className="relative space-y-4">
                <Heading level={2} step="display-m">Competition details</Heading>
                <Notice tone="info" title="Entry fees">
                  Coaches pay entry fees on this website, to Mallakhamb Competition and not to you directly.
                  We will agree with you how they are passed on.
                </Notice>
                <CompetitionFormFields form={form} setForm={setForm} places={places} showYear={false} />
                {INVITE_ONLY.includes(form.level?.value) && (
                  <Notice tone="info" title="By invitation">
                    State, National and International competitions are open only to invited coaches. You invite them after approval.
                  </Notice>
                )}
              </div>
            </Panel>

            {error && <Notice tone="danger" role="alert" title="Please check">{error}</Notice>}
            <Button type="submit" size="lg" block icon={Send} loading={sending}>Send request</Button>
          </form>
        )}
      </main>
    </div>
  );
};

export default HostCompetition;
