import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import PropTypes from 'prop-types';
import { CreditCard, CheckCircle, ArrowLeft, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { coachAPI } from '@/services/api';
import { logger } from '@/infrastructure/logger';
import { loadRazorpayScript, RAZORPAY_THEME } from '@/utils/payment/razorpay';
import { Button, Heading, Input, Notice, Panel, Tag as UiTag, TextLink } from '@/components/ui';
import { PageHeader } from '@/components/shell';
import {
  getCompetitionPlayerFeeRupees, calculateTeamPaymentAmount, calculatePlayerFee, unpaidPlayers, paidButRemoved,
  resolveFeeWindow, formatFeeWindowDate, FEE_PHASE,
} from '@/utils/scoring/competitionFee';


/** A one-message screen (done, no fee set, outside the window): a panel, one way back. */
const PayMessage = ({ tag, title, titleLevel = 1, onBack, children }) => (
  <div className="min-h-screen flex items-center justify-center px-[var(--pad)] bg-bg text-fg">
    <Panel variant="feature" className="w-full max-w-md grid gap-4 ui-fade-in">
      <UiTag tone="accent">{tag}</UiTag>
      <Heading level={titleLevel} step="display-m">{title}</Heading>
      {children}
      <Button block onClick={onBack}>Back to Dashboard</Button>
    </Panel>
  </div>
);
PayMessage.propTypes = {
  tag: PropTypes.node, title: PropTypes.node, titleLevel: PropTypes.number, onBack: PropTypes.func, children: PropTypes.node,
};

const CoachPayment = () => {
  const navigate = useNavigate();
  const [team, setTeam] = useState(null);
  const [loading, setLoading] = useState(true);
  const [processing, setProcessing] = useState(false);
  /*
   * How this page came to be showing a submitted team: 'paid' or 'free' when
   * the coach submitted it on this visit, 'already' when it was submitted
   * before they arrived. The refetch after a submit sees `isSubmitted` too, so
   * that alone can't tell a fresh success from a return visit.
   */
  const [submittedVia, setSubmittedVia] = useState(null);

  /*
   * Discount code.
   *
   * `discountEnabled` comes from the server — the code itself never reaches the
   * browser, and neither does any hint of it. `appliedDiscount` holds the
   * server's quote, so what is shown as the new total is the server's number
   * and not one this page worked out for itself.
   */
  const [discountEnabled, setDiscountEnabled] = useState(false);
  const [discountCode, setDiscountCode] = useState('');
  const [appliedDiscount, setAppliedDiscount] = useState(null);
  const [checkingCode, setCheckingCode] = useState(false);

  useEffect(() => { fetchTeamData(); }, []);

  const fetchTeamData = async () => {
    try {
      const response = await coachAPI.getDashboard();
      // API returns: { success: true, data: { team: {...}, competitionId, totalTeams, discount } }
      const payload = response.data?.data || response.data;
      const teamData = payload?.team;
      setTeam(teamData);
      setDiscountEnabled(payload?.discount?.enabled === true);

      // Submitted before this visit — unless this visit is what submitted it.
      if (teamData?.isSubmitted) {
        setSubmittedVia((prev) => prev ?? 'already');
      }
    } catch {
      toast.error('Failed to load team data');
      navigate('/coach/dashboard');
    } finally {
      setLoading(false);
    }
  };

  /**
   * Ask the server what this entry costs with the code applied.
   *
   * Quote only — nothing is submitted here, and a valid code grants nothing
   * that the redeem call does not check again for itself.
   */
  const handleApplyDiscount = async () => {
    const code = discountCode.trim();
    if (!code) {
      toast.error('Enter a discount code');
      return;
    }

    try {
      setCheckingCode(true);
      const response = await coachAPI.validateDiscountCode(code);
      const quote = response.data?.data || response.data;
      setAppliedDiscount(quote);
      toast.success(`Discount code applied — ${quote?.percent ?? 100}% off`);
    } catch (error) {
      setAppliedDiscount(null);
      toast.error(error?.response?.data?.message || 'That discount code is not valid');
    } finally {
      setCheckingCode(false);
    }
  };

  const handleRemoveDiscount = () => {
    setAppliedDiscount(null);
    setDiscountCode('');
  };

  /**
   * Submit at no charge.
   *
   * A fully discounted entry never reaches Razorpay — the gateway has no
   * zero-value order — so this is its own endpoint rather than a variant of the
   * checkout flow, and it re-validates the code before submitting anything.
   */
  const handleFreeSubmit = async () => {
    try {
      setProcessing(true);
      await coachAPI.redeemDiscountCode(discountCode.trim());
      setSubmittedVia('free');
      toast.success('Discount applied. Team submitted for the competition.');
      await fetchTeamData();
    } catch (error) {
      const message = error?.response?.data?.message || 'Could not submit with that discount code.';
      toast.error(message);
      logger.error('Discount redemption failed:', { error: message });
      // The code may have been switched off between quoting and redeeming, so
      // drop the quote rather than leaving a ₹0 total the server will refuse.
      setAppliedDiscount(null);
    } finally {
      setProcessing(false);
    }
  };

  /**
   * A reopened team with nobody new to pay for (owner, 2026-11-17): every
   * player is already paid, Razorpay has no ₹0 order, so it is submitted
   * directly — the server refuses if anyone still owes.
   */
  const handleResubmit = async () => {
    try {
      setProcessing(true);
      await coachAPI.resubmitPaidTeam();
      setSubmittedVia('free');
      toast.success(reopened ? 'Team submitted again — nothing new to pay.' : 'Team submitted — this competition has no entry fee.');
      await fetchTeamData();
    } catch (error) {
      const message = error?.response?.data?.message || error?.response?.data?.error?.message || 'Could not submit the team.';
      toast.error(message);
      logger.error('Resubmit failed:', { error: message });
    } finally {
      setProcessing(false);
    }
  };

  const handlePayment = async () => {
    try {
      setProcessing(true);

      const isLoaded = await loadRazorpayScript();
      if (!isLoaded) {
        setProcessing(false);
        toast.error('Razorpay checkout failed to load. Disable ad-block/privacy extensions or try another network.');
        return;
      }

      const orderResponse = await coachAPI.createPaymentOrder();
      // API returns: { success: true, data: { order, razorpayKeyId, team } }
      const responseData = orderResponse.data?.data || orderResponse.data;
      const { order, razorpayKeyId, team: orderTeam } = responseData;

      if (!order?.id || !razorpayKeyId) {
        setProcessing(false);
        toast.error('Unable to initialize payment. Please try again.');
        return;
      }

      const options = {
        key: razorpayKeyId,
        name: 'Mallakhamb Competition',
        description: `Registration for ${orderTeam?.name || team?.name || 'Team'}`,
        order_id: order.id,
        retry: {
          enabled: true,
          max_count: 3
        },
        timeout: 900, // 15 minutes in seconds
        handler: async (response) => {
          try {
            setProcessing(true);
            await coachAPI.verifyPaymentAndSubmit(response);
            setSubmittedVia('paid');
            toast.success('Payment successful! Team submitted for competition.');
            // Refresh team data to get updated submission status
            await fetchTeamData();
          } catch (error) {
            const errorMessage = error?.response?.data?.message || 'Payment verification failed. Please contact support with your payment reference.';
            toast.error(errorMessage);
            
            // Log error for debugging
            logger.error('Payment verification failed:', {
              error: errorMessage,
              paymentId: response?.razorpay_payment_id,
              orderId: response?.razorpay_order_id
            });
          } finally {
            setProcessing(false);
          }
        },
        modal: {
          ondismiss: () => {
            setProcessing(false);
            toast.error('Payment cancelled. Please try again when ready.');
            logger.info('Payment modal dismissed by user');
          },
          escape: true,
          backdropclose: false,
          confirm_close: true,
          animation: true,
        },
        prefill: {
          name: orderTeam?.name || team?.name || '',
        },
        theme: {
          color: RAZORPAY_THEME,
        },
        method: {
          upi: true,
          card: true,
          netbanking: true,
          wallet: true,
        },
        config: {
          display: {
            blocks: {
              banks: {
                name: 'All payment methods',
                instruments: [
                  {
                    method: 'upi'
                  },
                  {
                    method: 'card'
                  },
                  {
                    method: 'netbanking'
                  },
                  {
                    method: 'wallet'
                  }
                ]
              }
            },
            sequence: ['block.banks'],
            preferences: {
              show_default_blocks: true
            }
          }
        }
      };

      if (!window.Razorpay) {
        setProcessing(false);
        toast.error('Payment gateway is unavailable right now. Please retry.');
        return;
      }

      const instance = new window.Razorpay(options);
      instance.open();
    } catch (error) {
      toast.error(error?.response?.data?.message || 'Payment failed. Please try again.');
      setProcessing(false);
    }
  };

  const basePlayerFee = getCompetitionPlayerFeeRupees(team?.competition);
  const feeConfigured = basePlayerFee !== null;

  /*
   * The registration window, resolved the same way the server resolves it
   * (`Server/src/config/payment.config.js`). The coach has to see the same
   * total the order will be created for — a page that quotes the base fee while
   * Razorpay asks for base + late fee is worse than one that refuses to load.
   */
  const feeWindow = resolveFeeWindow(team?.competition);
  // A team the Super Admin reopened lists who has paid: only the others owe.
  const paidEntries = team?.paidEntries || [];
  const reopened = paidEntries.length > 0;
  const owing = unpaidPlayers(team?.players || [], paidEntries);
  const playerCount = owing.length;
  const lateFeeTotal = feeWindow.lateFeePerPlayer * playerCount;
  const nothingNewToPay = reopened && playerCount === 0 && (team?.players?.length || 0) > 0;
  // Paid players the coach removed after the reopen: their fee is not refunded.
  const removedPaid = paidButRemoved(team?.players || [], paidEntries);
  const removedNote = removedPaid.count > 0
    ? ` ${removedPaid.count} player${removedPaid.count === 1 ? '' : 's'} removed after payment: entry fees are non-refundable, so ₹${removedPaid.amount.toLocaleString()} is not refunded.`
    : '';

  /** What the entry costs before any discount. */
  const calculateTotal = () => {
    if (!feeConfigured || !team?.players) return 0;
    return calculateTeamPaymentAmount(team.players, team.competition, new Date(), paidEntries);
  };

  /*
   * What is actually owed.
   *
   * Taken from the server's quote rather than recomputed here — this page must
   * never be the thing that decides a fee is zero.
   */
  const discountApplied = appliedDiscount?.applied === true;
  // A free meet (₹0 player fee, no late fee yet): Razorpay has no ₹0 order, so
  // the team goes through the same no-charge submit as a fully paid reopen.
  const freeEntry = !reopened && feeConfigured && playerCount > 0 && calculateTotal() === 0;
  const submitWithoutPayment = nothingNewToPay || freeEntry;
  const payableTotal = discountApplied ? (appliedDiscount.payableAmount ?? 0) : calculateTotal();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-bg">
        <p className="type-body-s text-fg-muted flex items-center gap-3 m-0">
          <span className="ui-spinner" aria-hidden="true" />
          Loading payment details...
        </p>
      </div>
    );
  }

  if (submittedVia) {
    const isAlreadySubmitted = submittedVia === 'already';
    const COPY = {
      already: { tag: 'Submitted', title: 'Team Already Submitted' },
      paid: { tag: 'Paid', title: 'Payment Successful!' },
      free: { tag: 'Submitted', title: 'Team Submitted Successfully!' },
    };

    return (
      <PayMessage onBack={() => navigate('/coach/dashboard')} tag={COPY[submittedVia].tag} titleLevel={2}
        title={COPY[submittedVia].title}>
        <p className="type-body text-fg-muted m-0">
          {isAlreadySubmitted
            ? `Your team "${team?.name}" has already been submitted for the competition.`
            : `Your team "${team?.name}" has been successfully submitted for the competition.`
          }
        </p>
        <Notice tone="info">To make any changes to your team, please contact the admin.</Notice>
      </PayMessage>
    );
  }

  if (team && !feeConfigured) {
    return (
      <PayMessage onBack={() => navigate('/coach/dashboard')} tag="Payment" title="Per-player fee not set">
        <p className="type-body-s text-fg-muted m-0">
          This competition does not have a valid per-player registration fee. Ask a super admin to edit the competition and set the fee, then try again.
        </p>
      </PayMessage>
    );
  }

  /*
   * Outside the window there is nothing to do on this page.
   *
   * The server refuses to create an order in either state, so rendering the
   * checkout would only offer a button that answers with an error — this says
   * which dates apply instead.
   */
  if (team && !feeWindow.canPay && !nothingNewToPay) {
    const notOpen = feeWindow.phase === FEE_PHASE.NOT_OPEN;
    return (
      <PayMessage onBack={() => navigate('/coach/dashboard')} tag="Payment" title={notOpen ? 'Registration has not opened yet' : 'Registration is closed'}>
        <p className="type-body-s text-fg-muted m-0">
          {notOpen
            ? `Fees for ${team?.competition?.name || 'this competition'} can be paid from `
              + `${formatFeeWindowDate(feeWindow.opensAt)}. Come back on or after that date.`
            : `Fees for ${team?.competition?.name || 'this competition'} closed at the end of `
              + `${formatFeeWindowDate(feeWindow.closesAt)}. Contact the organisers if you still need to enter.`}
        </p>
      </PayMessage>
    );
  }

  return (
    <div className="min-h-screen bg-bg text-fg">
      <div className="max-w-5xl mx-auto px-[var(--pad)] pb-12">
        <div className="pt-6">
          <TextLink as="button" type="button" className="ui-link--quiet" onClick={() => navigate('/coach/dashboard')}>
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            Back to Dashboard
          </TextLink>
        </div>
        <PageHeader
          eyebrow="Registration"
          title="Team Payment"
          lede={(
            <>
              Complete your team registration for the competition
              {team?.competition?.name && <span className="block mt-1 text-fg font-semibold">{team.competition.name}</span>}
            </>
          )}
        />

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Team Summary */}
          <Panel className="h-full">
            <div className="grid gap-1 mb-5">
              <p className="type-tag text-fg-muted m-0">Team Summary</p>
              <Heading level={2} step="display-s" asIs>{team?.name}</Heading>
            </div>
            <div className="space-y-3">
              <div className="flex justify-between py-2 border-b border-line">
                <span className="text-fg-muted type-body-s">Total Players</span>
                <span className="text-fg font-semibold type-body-s tabular-nums">{team?.players?.length || 0}</span>
              </div>
              <div>
                <p className="type-tag text-fg-muted mt-0 mb-2">Age Group Distribution</p>
                {team?.players && (() => {
                  const grouped = {};
                  team.players.forEach(p => {
                    const key = `${p.gender} ${p.ageGroup}`;
                    grouped[key] = (grouped[key] || 0) + 1;
                  });
                  return Object.entries(grouped).map(([group, count]) => (
                    <div key={group} className="flex justify-between py-1.5">
                      <span className="text-fg-muted type-body-s">{group}</span>
                      <span className="text-fg type-body-s tabular-nums">{count} players</span>
                    </div>
                  ));
                })()}
              </div>
            </div>
          </Panel>

          {/* Payment */}
          <Panel variant="feature">
            <div className="grid gap-1 mb-5">
              <Heading level={2} step="display-s">Payment Details</Heading>
              <p className="type-caption text-fg-muted m-0">Per-player fee for this competition (no base fee)</p>
            </div>

            {/* Late-fee notice: the total below is bigger than the rows add up
                to, and the coach is owed the reason before they pay it. */}
            {feeWindow.isLate && (
              <Notice tone="warning" title="Late fee applies" className="mb-5">
                The last date to pay without a penalty was {formatFeeWindowDate(feeWindow.dueBy)}.
                A late fee of ₹{feeWindow.lateFeePerPlayer.toLocaleString()} per athlete is added
                to the fees below. Registration closes at the end of {formatFeeWindowDate(feeWindow.closesAt)}.
              </Notice>
            )}

            {!feeWindow.isLate && feeWindow.dueBy && feeWindow.lateFeePerPlayer === 0 && Number(team?.competition?.lateFee) > 0 && (
              <p className="type-caption text-fg-muted mt-0 mb-5">
                Pay by {formatFeeWindowDate(feeWindow.dueBy)} to avoid a late fee of
                {' '}₹{Number(team.competition.lateFee).toLocaleString()} per athlete.
              </p>
            )}

            {reopened && (
              <Notice tone="info" title="Team reopened by the admin" className="mb-5">
                {nothingNewToPay
                  ? `Every player is already paid for. Submit the team again to lock it — nothing is charged.${removedNote}`
                  : `Players already paid for are not charged again, and a player replacing a removed one takes their paid place. You pay only for the ${playerCount} new player${playerCount === 1 ? '' : 's'}.${removedNote}`}
              </Notice>
            )}

            {/* Fee breakdown */}
            <div className="mb-6 pay-sheet">
              {team?.players?.length > 0 ? (
                <div className="max-h-[200px] overflow-y-auto pr-2 mb-3">
                  {team.players.map((p, i) => (
                    <div key={p.player?._id || i} className="pay-sheet__row">
                      <div className="min-w-0">
                        <span className="text-fg">{p.player?.firstName} {p.player?.lastName}</span>
                        <span className="text-fg-muted type-caption ml-2">
                          ({typeof p.apparatus === 'string' ? p.apparatus : (Object.keys(p.apparatus||{}).length > 0 ? 'Multiple' : 'Base')})
                        </span>
                      </div>
                      {!owing.includes(p)
                        ? <span className="text-success-fg type-caption">Paid</span>
                        : <span className="text-fg tabular-nums">₹{calculatePlayerFee(p, team.competition).toLocaleString()}</span>}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="pay-sheet__row">
                  <span className="text-fg-muted">No players</span>
                  <span className="text-fg tabular-nums">₹0</span>
                </div>
              )}

              {removedPaid.count > 0 && (
                <div className="pay-sheet__row pay-sheet__row--rule" data-testid="removed-paid-row">
                  <span className="text-fg">
                    Removed after payment
                    <span className="text-fg-muted type-caption ml-2">
                      ({removedPaid.count} player{removedPaid.count === 1 ? '' : 's'} · Non-refundable entry fee)
                    </span>
                  </span>
                  <span className="text-fg-muted tabular-nums">₹{removedPaid.amount.toLocaleString()} not refunded</span>
                </div>
              )}

              {lateFeeTotal > 0 && (
                <div className="pay-sheet__row pay-sheet__row--rule">
                  <span className="text-fg">
                    Late fee
                    <span className="text-fg-muted type-caption ml-2">
                      (₹{feeWindow.lateFeePerPlayer.toLocaleString()} × {playerCount})
                    </span>
                  </span>
                  <span className="text-warning-fg tabular-nums">+₹{lateFeeTotal.toLocaleString()}</span>
                </div>
              )}

              {discountApplied && (
                <div className="pay-sheet__row pay-sheet__row--rule">
                  <span className="text-fg">
                    Discount code
                    <span className="text-fg-muted type-caption ml-2">({appliedDiscount.percent}% off)</span>
                  </span>
                  <span className="text-success-fg tabular-nums">
                    −₹{(appliedDiscount.discountAmount ?? 0).toLocaleString()}
                  </span>
                </div>
              )}

              <div className="pay-sheet__total">
                <span className="type-tag text-fg">Total Amount</span>
                <span className="flex items-baseline gap-2">
                  {discountApplied && (
                    <span className="text-fg-muted type-body-s line-through tabular-nums">
                      ₹{calculateTotal().toLocaleString()}
                    </span>
                  )}
                  <span className="type-num-m pay-sheet__amount">
                    ₹{payableTotal.toLocaleString()}
                  </span>
                </span>
              </div>
            </div>

            {/* Discount code — only when the server says codes are being taken */}
            {discountEnabled && !submitWithoutPayment && (
              <div className="mb-6">
                {discountApplied ? (
                  <Notice tone="success" title={`${appliedDiscount.percent}% off applied`}>
                    <div className="flex items-center justify-between gap-3">
                      <span>Nothing to pay for this entry</span>
                      <Button variant="ghost" size="sm" onClick={handleRemoveDiscount} disabled={processing}>Remove</Button>
                    </div>
                  </Notice>
                ) : (
                  <div className="ui-field">
                    <label htmlFor="discount-code" className="ui-field__label type-tag">Discount Code</label>
                    <div className="flex gap-2">
                      <Input
                        id="discount-code"
                        type="text"
                        autoComplete="off"
                        autoCapitalize="characters"
                        spellCheck="false"
                        placeholder="Enter code"
                        value={discountCode}
                        disabled={checkingCode || processing}
                        onChange={(e) => setDiscountCode(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleApplyDiscount(); } }}
                        className="flex-1 min-w-0"
                      />
                      <Button variant="line" onClick={handleApplyDiscount}
                        disabled={checkingCode || processing || !discountCode.trim()}>
                        {checkingCode ? 'Checking…' : 'Apply'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/*
              * Checkout.
              *
              * At ₹0 this is NOT a payment button with a different label — it
              * calls a different endpoint. Razorpay has no zero-value order,
              * so a fully discounted entry has to be submitted directly.
              */}
            <div className="space-y-4">
              <Button
                size="lg"
                block
                onClick={submitWithoutPayment ? handleResubmit : discountApplied ? handleFreeSubmit : handlePayment}
                loading={processing}
                icon={processing ? null : (discountApplied || submitWithoutPayment ? CheckCircle : CreditCard)}
              >
                {processing
                  ? (discountApplied || submitWithoutPayment ? 'Submitting Team…' : 'Processing Payment...')
                  : nothingNewToPay
                    ? 'Submit Team — Nothing New to Pay'
                    : freeEntry
                      ? 'Submit Team — No Fee'
                      : discountApplied
                        ? 'Submit Team — No Payment Due'
                        : `Pay ₹${calculateTotal().toLocaleString()}`}
              </Button>

              <p className="flex items-center justify-center gap-2 text-fg-muted type-caption m-0">
                <Lock className="w-3 h-3" aria-hidden="true" />
                {nothingNewToPay ? 'Checked on the server: every player is paid for' : freeEntry ? 'This competition charges no entry fee' : discountApplied ? 'Discount verified on the server' : 'Secure Razorpay checkout'}
              </p>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
};

export default CoachPayment;
