# Laundry Center social sign-in

Users sign in with their Laundry Center password first, then open **Account Security → Connected sign-in accounts**. The Connect action verifies the current password and a fresh authenticator code when MFA is enabled. The provider verifies ownership of its account and returns the account ID. Account Security shows the connected ID and the provider email when verified. Disconnect uses the same account checks. Existing passwords and workspace permissions continue to apply. Social sign-in uses the existing authenticator challenge for accounts with MFA enabled.

Social sign-in requires a previously connected identity. The app neither creates an account nor matches an existing account based on the provider email. Disconnecting stops future use of that provider for sign-in. Existing Laundry Center sessions remain subject to normal sign-out and expiry.

## Provider registration

Apply the additive schema with `npm run migrate` after backing up MariaDB. Store credentials in Laundry Center's hosting secret configuration. Configure `AUTH_SIGNIN_ORIGIN=https://laundry.center` or use that default. The legacy domain does not start sign-in flows using this configuration.

| Provider | Provider-side setup | Private configuration | Exact redirect URL |
| --- | --- | --- | --- |
| Google | Create or update a Web OAuth client and configure the consent screen. | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | `https://laundry.center/account/social/google/callback` |
| LinkedIn | Enable **Sign in with LinkedIn using OpenID Connect** for the developer app. | `AUTH_LINKEDIN_CLIENT_ID`, `AUTH_LINKEDIN_CLIENT_SECRET` | `https://laundry.center/account/social/linkedin/callback` |
| Apple | Associate a Services ID with the primary App ID, register the verified website and return URL, and create a Sign in with Apple key. The callback receives a form POST. | `AUTH_APPLE_CLIENT_ID` (Services ID), `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID`, `AUTH_APPLE_KEY_FILE` (absolute path to the private .p8 file). A pre-signed `AUTH_APPLE_CLIENT_SECRET` is also accepted and has to be rotated before expiry. | `https://laundry.center/account/social/apple/callback` |

For Google, you can also install the downloaded Web client JSON outside the document root with mode 0600. On the production cPanel account, the default is `~/private/laundrocat-auth/google-client.json`. Override the path with `AUTH_GOOGLE_CONFIG_FILE`. Explicit Google client ID and secret settings take precedence as a pair.

LinkedIn also accepts a private JSON file with `client_id` and `client_secret` fields. Its default production path is `~/private/laundrocat-auth/linkedin-client.json`; use `AUTH_LINKEDIN_CONFIG_FILE` to override it.

Apple also supports a private `~/private/laundrocat-auth/apple-client.json` file with `client_id`, `team_id`, and `key_id`. Keep `AuthKey_<key_id>.p8` alongside it with mode 0600. Use `AUTH_APPLE_CONFIG_FILE` to override the JSON location.

Provider client IDs must be the ones issued to the configured app. Keep the Apple key file outside the document root and repository. When the Apple key and Team ID are configured, the app signs short-lived Apple client secrets on demand. If reusing a provider app, register the new redirect URI first and verify that the app's provider policy allows both sites. Provider subject identifiers can be app-specific, so users connect separately in Laundry Center.

After restarting, test each enabled provider with a password-backed account. Verify connect, sign-out, provider sign-in, MFA, rejection of an unconnected identity, and disconnect. Remote provider registration and live sign-in were not part of the local test fixtures.

- [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect)
- [LinkedIn OpenID Connect](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/sign-in-with-linkedin-v2)
- [Apple Sign In token validation](https://developer.apple.com/documentation/signinwithapplerestapi/generate-and-validate-tokens)
