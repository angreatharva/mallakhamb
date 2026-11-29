/**
 * Validation for the Password Help Desk routes (routes/password-helpdesk.routes.js).
 * Who may act on which account is the service's decision, not this file's.
 *
 * @module validators/helpdesk.validator
 */

const { body, param, query } = require('express-validator');

const ACCOUNT_TYPES = ['player', 'coach', 'judge', 'admin'];

const account = () => [
  param('type').isIn(ACCOUNT_TYPES).withMessage('Unknown account type'),
  param('accountId').isMongoId().withMessage('Invalid account id'),
];

const reason = () => body('reason')
  .isString().withMessage('Give a reason (at least 5 characters)')
  .bail()
  .trim()
  .isLength({ min: 5, max: 500 }).withMessage('Give a reason (at least 5 characters)');

const search = () => [
  query('q').isString().trim().isLength({ min: 2, max: 60 }).withMessage('Type at least two characters'),
  query('type').optional({ values: 'falsy' }).isIn(ACCOUNT_TYPES).withMessage('Unknown account type'),
];

const issueCode = () => account();

const temporaryPassword = () => [...account(), reason()];

const changeEmail = () => [
  ...account(),
  param('type').isIn(['player', 'coach', 'judge']).withMessage('Only a coach, player or judge email can be changed here'),
  body('email').isString().trim().isEmail().withMessage('Enter a valid email address').isLength({ max: 254 }),
  body('emailType').optional({ values: 'falsy' }).isIn(['self', 'guardian']).withMessage('emailType must be self or guardian'),
  reason(),
];

const emailSettings = () => [
  body('dailyLimit').isInt({ min: 1, max: 100000 }).withMessage('Daily limit must be a whole number from 1 to 100000').toInt(),
  body('reserve').isInt({ min: 0, max: 100000 }).withMessage('Reserve must be a whole number, 0 or more').toInt(),
  reason(),
];

module.exports = { search, issueCode, temporaryPassword, changeEmail, emailSettings, ACCOUNT_TYPES };
