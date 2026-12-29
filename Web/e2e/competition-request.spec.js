import { test, expect } from '@playwright/test';
import { chooseFromDropdown, field, superAdminSignIn, tick } from './support/superadmin-flows.js';

/**
 * "Host a competition": an organiser sends a request from the home page and the
 * Super Admin turns it into a competition (docs/competition-requests-plan.md).
 * Writes one request, one competition and one admin; run it on a test database.
 *
 *   npx playwright test e2e/competition-request.spec.js
 */

const stamp = Date.now();
const NAME = `Request Trophy ${stamp}`;
const EMAIL = `organiser${stamp}@example.test`;
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test('a request from the home page becomes a competition', async ({ page }) => {
  test.setTimeout(3 * 60_000);

  await page.goto('/');
  const host = page.locator('.hero__host');
  await expect(host).toBeInViewport({ ratio: 1 });
  await host.click();
  await expect(page.getByRole('heading', { name: 'Host a competition' })).toBeVisible();
  await expect(page.getByText('Assign Admins')).toHaveCount(0);

  const send = page.getByRole('button', { name: 'Send request' });
  await send.click();
  await expect(page.getByRole('alert')).toContainText('Enter your name');

  await page.getByLabel('Your name').fill('Asha Organiser');
  await page.getByLabel('Club or organisation').fill('Pune Mallakhamb Club');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Phone').fill('+91 98765 43210');
  await field(page, 'Competition Name').fill(NAME);
  await chooseFromDropdown(page, 'Level', 'State');
  await expect(page.getByText('By invitation')).toBeVisible();
  await field(page, 'Place').fill('Pune');
  await field(page, 'Start Date').fill(day(60));
  await field(page, 'End Date').fill(day(61));
  await field(page, 'BASE FEE').fill('250');
  await tick(page.getByRole('checkbox', { name: 'Pole Mallakhamb', exact: true }).first());
  await tick(page.getByRole('radio', { name: /^6 Players/ }));
  await send.click();
  await expect(page.getByRole('alert')).toContainText('age group');
  await tick(page.getByRole('checkbox', { name: /^Select All/ }));
  await send.click();
  await expect(page.getByRole('heading', { name: 'Request sent' })).toBeVisible();
  await expect(page.getByText(EMAIL)).toBeVisible();

  await superAdminSignIn(page);
  await page.goto('/superadmin/dashboard/overview');
  await page.getByRole('link', { name: 'Review' }).click();
  const row = page.getByRole('listitem').filter({ hasText: NAME });
  await expect(row).toContainText('Waiting');
  await row.getByText('All details').click();
  await expect(row).toContainText('₹250 per player');
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('dialog')).toContainText(EMAIL);
  await page.getByRole('button', { name: 'Approve and create' }).click();
  await expect(row).toContainText('Approved', { timeout: 20_000 });

  await page.getByRole('button', { name: 'Competitions', exact: true }).click();
  await expect(page.getByText(NAME).first()).toBeVisible();
});
