# Individual mock test bundles

## Deployment

1. Verify that MongoDB has capacity for the new MockTestBundle and BundlePurchase collections. Back up the application database and review the existing index sync procedure before rollout. Run `npm run db:indexes` from the backend against the intended database before enabling sales. This command also synchronizes unrelated indexes. Unique indexes enforce one trial per learner and paper, one order per learner and bundle, and unique provider payment references.
2. Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET` on the API server. Use matching test-mode credentials first. The webhook signing secret must match the webhook configuration. Keep both secrets out of frontend settings.
3. Enable automatic capture and register the public HTTPS POST endpoint `/api/v1/individual/bundles/webhook` for `payment.captured` and `order.paid`. Adjust the API prefix if configured differently. Preserve the original request bytes through any reverse proxy.
4. Deploy the API and frontend. Run a test checkout and confirm that a verified payment unlocks the tests, the purchase appears once in sales, and a duplicate webhook has no effect. Repeat with the checkout window closed before confirmation to verify webhook recovery. Switch both the keys and webhook to live mode only after validation.

## Exam categories

Open Plans → Mock Test Bundles → Exam Categories in the Super Admin workspace. Create or edit a category, set its icon, subtitle and display order, and choose the bundles it should list. Alternatively, use the Exam categories checkboxes in the bundle editor. Each bundle can appear under multiple exams. Hiding a category keeps the assignments and does not change ownership or eligibility. Unassigned published bundles remain visible in the unfiltered catalogue.

## Creating a series

Under Platform Mocks, reserve new paid papers under Bundle Access before publishing. Otherwise published standalone mocks are free by default. Open Plans → Mock Test Bundles and create a bundle. Select published platform mocks, arrange them, mark the trials, enter the INR price, preview and publish. An eligible learner must qualify for the bundle and all included tests. Each class or board selection is an alternative match.

Purchases retain their original list of mock IDs. An open checkout reuses its original Razorpay order, price and test list. Archiving removes the offering from sale while existing purchases and payment confirmations remain valid. Former bundle papers remain protected. Papers reserved by an order or listed in a published bundle cannot be unpublished.

The sales report counts distinct learners who started a trial in the bundle. Conversion is the percentage of those learners who subsequently bought that bundle. Direct purchases contribute to revenue and purchase count. When a trial is shared, its first start consumes the free attempt across all bundles. A start from the standalone catalog credits the oldest eligible trial bundle.

Existing individual plan assignments continue to grant their original mock access. Until an explicit AI allowance is assigned or cleared, the existing plan also supplies the learner's AI limit. New AI allowance assignments have no effect on mock access. Organisation subscriptions are unchanged.


## Atlas development database

The configured exam database uses BUNDLE_SHARED_DATABASE=exam. This setting selects the existing examapplications collection, using bundleRecordType to separate category, bundle and purchase documents. Keep this setting on every service targeting that database. Removing it without migrating the data switches reads to empty default collections and could expose paid tests. Other databases use separate collections by default.

In development, set BUNDLE_PREVIEW_ID=all for simulated checkout on every eligible bundle, or set it to one bundle ID to preview only that bundle. Restart the API after changes. Production ignores this setting. Preview purchases are marked simulated and excluded from sales. Clearing the ID and restarting the API disables the preview and its purchase grants. A later real checkout replaces the simulated order. Trial attempts and results remain in learner history.
