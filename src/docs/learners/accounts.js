import {
  field as f,
  number as n,
  date,
  id,
  object as obj,
  list,
  nullable,
  challenge,
  profile,
  email,
  token,
  job,
  userAgent,
} from './fields.js';
const name = f('Learner name displayed in the profile.', 'Asha Rao');
const registrationNumber = f('School-issued registration number.', 'STU-2026-014');
const timestamps = {
  createdAt: date('Time the record was created.'),
  updatedAt: date('Most recent change to this record.'),
};
const organisationId = f(
  'Workspace ID. Use the school slug in URLs, not this ID.',
  '610000000000000000000001',
);
const notice = obj('One inbox notification.', {
  organisationId,
  id: id('notification', 'Use this ID to mark this notification as read.'),
  userId: id('student', 'Recipient account ID.'),
  type: f('Event used to select the destination screen.', 'results_published'),
  title: f('Inbox heading.', 'Results published'),
  body: f('Message to show in the inbox.', 'Your algebra results are available.'),
  link: f('Relative destination within the learner application.', '/exam/results'),
  meta: obj('Context for the linked result.', {
    examId: id('exam', 'Scheduled exam whose results were released.'),
  }),
  readAt: nullable(date('When the notification was read. Null means unread.')),
  ...timestamps,
});
const otp = obj('Keep this challenge until verification or expiry.', {
  challengeId: f('Pass this opaque ID with the code to POST /individual/auth/login.', challenge),
  expiresInSeconds: n('Seconds remaining before this challenge expires.', 600),
  resendAfterSeconds: n('Seconds to wait before requesting another code.', 60),
});
const revoked = obj('Session revocation result.', {
  revoked: n('Number of refresh sessions invalidated.', 2),
});
export function accountResponses(individual) {
  const role = f('Learner account type.', individual ? 'individual' : 'student');
  const user = obj('Signed-in learner. Optional fields depend on the sign-in method and profile.', {
    id: id('student', 'Learner account ID.'),
    fullName: name,
    email: f('Address used for sign-in.', email),
    role,
    organisationId,
    isActive: f('True when this account is enabled.', true),
    hasDateOfBirth: f('Whether a birth date is available for candidate verification.', !individual),
    status: f('Account access state.', 'active'),
    permissions: {
      ...list('Capabilities granted to this account.', f('Permission identifier.', 'attempt:take')),
      example: ['attempt:take', 'result:read_own'],
    },
    subjects: {
      ...list('Authoring assignments. Empty for learners.', id('subject', 'Assigned subject ID.')),
      example: [],
    },
    classes: {
      ...list(
        'School class memberships.',
        obj('Assigned class.', {
          id: id('class', 'School class ID.'),
          name: f('Class label.', 'Grade 10'),
          code: f('School class code.', 'G10'),
        }),
      ),
      ...(individual && { example: [] }),
    },
    ...(individual
      ? {
          academicProfile: obj('Optional selections from the active curriculum.', profile),
          individualPlanId: nullable(id('plan', 'Plan granting mock access.')),
          aiQuotaId: nullable(id('plan', 'Plan supplying a separate AI allowance.')),
        }
      : {
          registrationNumber,
          batch: f('Assigned school batch.', '10-A'),
        }),
    lastLoginAt: date('Last successful sign-in.'),
    ...timestamps,
  });
  const session = obj('Use the access token for protected calls. Refresh with the cookie.', {
    user: obj('Session identity. GET /auth/me expands the class IDs into class records.', {
      ...user.properties,
      classes: {
        ...list('School class IDs at sign-in or refresh.', id('class', 'School class ID.')),
        ...(individual && { example: [] }),
      },
    }),
    accessToken: f('Paste this value in Authorize without a Bearer prefix.', token),
    expiresIn: f('Configured token lifetime. For example, 15m means 15 minutes.', '15m'),
  });
  return {
    '/branding': obj('Public sign-in screen settings.', {
      name: f('Workspace name.', individual ? 'Individual learning' : 'Example School'),
      themeColor: f('Primary CSS colour.', individual ? '#ff9b60' : '#194689'),
      ...(!individual && {
        slug: f('School URL segment.', 'test-school'),
        tagline: f('School introduction.', 'Learn together'),
        logoUrl: f('School logo image URL.', 'https://example.com/logo.png'),
        loginPage: obj('Optional sign-in screen overrides.', {
          title: f('Custom heading.', 'Welcome'),
          message: f('Instructions below the heading.', 'Use your school email.'),
          panelColor: f('Panel background colour.', '#ffffff'),
          accentColor: f('Button and highlight colour.', '#194689'),
        }),
      }),
    }),
    '/auth/register': otp,
    '/auth/otp/request': otp,
    '/auth/login': session,
    '/auth/refresh': session,
    '/auth/me': obj('Current identity.', { user }),
    '/profile': user,
    '/auth/sessions': list(
      'Devices with an active refresh session.',
      obj('One session.', {
        sessionId: f('Refresh session identifier.', job),
        role,
        createdAt: date('Sign-in time.'),
        ip: f('Network address recorded at sign-in.', '203.0.113.10'),
        userAgent,
      }),
    ),
    '/auth/logout-all': revoked,
    '/auth/change-password': revoked,
    '/auth/reset-password': revoked,
    '/auth/forgot-password': obj('Confirmation independent of account existence.', {
      message: f(
        'Display without revealing whether the email is registered.',
        'If an account exists for that email, a reset link is ready.',
      ),
      resetToken: f(
        'Development only without email delivery. Production sends the token by email.',
        'example-password-reset-token',
      ),
      resetUrl: f(
        'Development-only reset link.',
        'https://example.com/test-school/reset-password?token=example-password-reset-token',
      ),
      expiresInSeconds: n('Development-only reset token lifetime in seconds.', 900),
    }),
    '/notifications': obj('Current inbox page.', {
      items: list('Notifications newest first.', notice),
      unreadCount: n('Unread count across all pages.', 2),
    }),
    '/notifications/unread-count': obj('Inbox badge.', {
      unreadCount: n('Total unread notifications.', 2),
    }),
    '/notifications/read-all': obj('Bulk update.', {
      updated: n('Previously unread notifications marked as read.', 2),
    }),
    '/notifications/{id}/read': notice,
  };
}
