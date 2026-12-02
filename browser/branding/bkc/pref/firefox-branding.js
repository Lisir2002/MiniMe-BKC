/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// BKC branding-specific preferences.
// No Mozilla update servers: this is an independent build.

pref("startup.homepage_override_url", "");
pref("startup.homepage_welcome_url", "");
pref("startup.homepage_welcome_url.additional", "");
// Disable automatic update checks (no BKC update server configured)
pref("app.update.enabled", false);
pref("app.update.auto", false);
pref("app.update.url.manual", "");
pref("app.update.url.details", "");
pref("app.update.service.enabled", false);

// No Mozilla crash-reporting / telemetry endpoints in this independent build.
pref("breakpad.reportURL", "");
pref("toolkit.crashreporter.reportURL", "");
pref("toolkit.telemetry.server", "");
pref("toolkit.telemetry.server_owner", "BKC");
pref("datareporting.policy.dataSubmissionEnabled", false);
pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);
pref("toolkit.telemetry.enabled", false);
pref("devtools.selfxss.count", 5);
