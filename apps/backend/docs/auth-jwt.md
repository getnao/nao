# JWT Sign-in

nao can sign users in with a JSON Web Token issued by your own identity system. The token usually arrives in a request header that your reverse proxy or gateway adds once it has authenticated the user. nao checks the token against your public keys, then opens a normal nao session.

## Prerequisites

JWT sign-in requires an **Enterprise Edition license** with the `sso` feature. It is only available on self-hosted deployments.

## How It Works

1. The browser opens the nao login page.
2. The page calls `POST /api/auth/jwt/sign-in`. Your proxy adds the token to that request in the header named by `JWT_AUTH_HEADER`.
3. nao verifies the token with your published keys and checks its issuer, audience, expiry and age.
4. nao finds the user by the token's `sub`, or creates the user on first sign-in, then sets the session cookie.
5. Every later request uses the nao session. Only the sign-in endpoint reads the token, so API keys, MCP clients and email/password sign-in keep working.

The endpoint also returns `{ "token": "<session token>" }`, which a server-side client can send as `Authorization: Bearer <session token>`.

## What your identity system must provide

- **A JWKS URL** served over https that publishes the public keys used to sign the tokens, for example `https://auth.example.com/.well-known/jwks.json`. Rotate keys by publishing the new key before signing with it.
- **Tokens signed with an asymmetric algorithm** (RS, PS, ES or EdDSA). Shared-secret algorithms such as HS256 are refused.
- **These claims in every token:**

| Claim            | Required | Description                                                                         |
| ---------------- | -------- | ----------------------------------------------------------------------------------- |
| `iss`            | **Yes**  | Must equal `JWT_AUTH_ISSUER`                                                        |
| `aud`            | **Yes**  | Must contain `JWT_AUTH_AUDIENCE`, so a token issued for another application fails   |
| `sub`            | **Yes**  | Stable user identifier. nao links the account to it, so it must never be reassigned |
| `exp`, `iat`     | **Yes**  | Expiry and issue time. Keep tokens short-lived                                      |
| `email`          | **Yes**  | The user's email, read from `JWT_AUTH_EMAIL_CLAIM`                                  |
| `name`           | No       | Display name, read from `JWT_AUTH_NAME_CLAIM`. Defaults to the email's local part   |
| `email_verified` | No       | `true` lets nao link the token to an existing nao account with the same email       |
| `groups`         | No       | List of group names, read from `JWT_AUTH_GROUPS_CLAIM`                              |

## Environment Variables

| Variable                           | Required | Default                   | Description                                                                        |
| ---------------------------------- | -------- | ------------------------- | ---------------------------------------------------------------------------------- |
| `JWT_AUTH_ENABLED`                 | **Yes**  | `false`                   | Turns JWT sign-in on                                                               |
| `JWT_AUTH_JWKS_URL`                | **Yes**  | —                         | https URL of the public keys. http is only accepted for `localhost`                |
| `JWT_AUTH_ISSUER`                  | **Yes**  | —                         | Expected `iss`                                                                     |
| `JWT_AUTH_AUDIENCE`                | **Yes**  | —                         | Expected `aud`                                                                     |
| `JWT_AUTH_HEADER`                  | No       | `authorization`           | Header holding the token, with or without a `Bearer ` prefix                       |
| `JWT_AUTH_ALGORITHMS`              | No       | all asymmetric algorithms | Comma-separated list, e.g. `RS256`. Pin it to the algorithm you sign with          |
| `JWT_AUTH_MAX_TOKEN_AGE`           | No       | `86400`                   | Refuses tokens whose `iat` is older than this many seconds, even if not expired    |
| `JWT_AUTH_SESSION_MAX_AGE`         | No       | `3600`                    | Lifetime in seconds of the nao session opened from a token                         |
| `JWT_AUTH_EMAIL_CLAIM`             | No       | `email`                   | Claim holding the email                                                            |
| `JWT_AUTH_NAME_CLAIM`              | No       | `name`                    | Claim holding the display name                                                     |
| `JWT_AUTH_GROUPS_CLAIM`            | No       | `groups`                  | Claim holding the group list                                                       |
| `JWT_AUTH_TRUST_EMAIL`             | No       | `false`                   | Treats every token email as verified, for systems that never send `email_verified` |
| `JWT_AUTH_DOMAINS`                 | No       | —                         | Comma-separated email domain allowlist                                             |
| `JWT_AUTH_GROUP_NAO_ROLE_MAPPING`  | No       | —                         | Maps groups to organization roles — see [Organization roles](#organization-roles)  |
| `JWT_AUTH_GROUP_NAO_GROUP_MAPPING` | No       | —                         | Maps groups to nao User Groups — see [User Groups](#user-groups)                   |

nao refuses to start when JWT sign-in is enabled with a missing JWKS URL, issuer or audience, a non-https JWKS URL, a symmetric algorithm, an invalid header name, a role mapping entry that is not `group:admin|user|viewer`, `NAO_MODE=cloud`, or `OIDC_PROVIDER_ID=jwt`.

```env
JWT_AUTH_ENABLED=true
JWT_AUTH_JWKS_URL=https://auth.example.com/.well-known/jwks.json
JWT_AUTH_ISSUER=https://auth.example.com
JWT_AUTH_AUDIENCE=nao
JWT_AUTH_HEADER=X-Forwarded-Access-Token
JWT_AUTH_ALGORITHMS=RS256
JWT_AUTH_GROUP_NAO_ROLE_MAPPING=nao-admins:admin,nao-analysts:user,nao-viewers:viewer
JWT_AUTH_GROUP_NAO_GROUP_MAPPING=finance-team:*:Analysts
```

## Proxy setup

The proxy must authenticate the user and add the token to requests sent to `/api/auth/jwt/sign-in`. It must also **remove any value the client sent in that header**, otherwise a user could present a token of their own choosing. nao still verifies every token, so a forged header without a valid signature is refused.

## Account linking

Accounts are keyed by `sub`, so a user whose email changes keeps the same nao account. When a token's email already belongs to a nao account that never signed in with a JWT, nao links the two only when the token says `email_verified: true` or `JWT_AUTH_TRUST_EMAIL=true`. Otherwise sign-in is refused with a message asking for a verified email.

## Organization roles

`JWT_AUTH_GROUP_NAO_ROLE_MAPPING` uses the same `group:role` format as `OIDC_GROUP_NAO_ROLE_MAPPING` and is re-applied on every sign-in. See the [OIDC group role mapping](auth-oidc.md#group-role-mapping) for the shared behaviour.

One difference: when the mapping is set, a token **without** the groups claim is refused, as is a token with no mapped group. Your identity system issues the token for nao, so a missing claim is treated as a misconfiguration rather than ignored.

The JWT role mapping cannot be combined with `OIDC_GROUP_NAO_ROLE_MAPPING` or the Microsoft Entra role mapping, because two sources would overwrite each other's roles.

## User Groups

Admins can map JWT groups to each nao User Group in its SSO settings, under **JWT groups**. Deployments can also keep the mappings in the environment:

```env
JWT_AUTH_GROUP_NAO_GROUP_MAPPING=finance-team:*:Analysts,leaders:stable-project-id:Managers
```

The format and precedence rules are the same as `OIDC_GROUP_NAO_GROUP_MAPPING`, described in the [OIDC User Group mapping](auth-oidc.md#user-group-mapping). Group names are matched case-insensitively. Memberships are synced at every sign-in and recorded as coming from `jwt`, so they never touch memberships synced from OIDC or Microsoft Entra. When the groups claim is missing, memberships stay as they were.

## Session lifetime

A session opened by JWT sign-in ends after `JWT_AUTH_SESSION_MAX_AGE` seconds, measured from sign-in and not extended by activity. The next page load goes back through the login page, which signs in again with the token the proxy provides. A user removed from your identity system therefore loses access within that delay.

## Troubleshooting

Refused sign-ins are logged as `JWT sign-in refused` with the reason, issuer and subject. The token itself is never logged.

| Symptom                                 | Likely cause                                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| "No sign-in token was sent"             | The proxy does not add the token to `/api/auth/jwt/sign-in`, or uses another header than `JWT_AUTH_HEADER` |
| "The sign-in token is invalid"          | The logged reason names the failing check: signature, `iss`, `aud`, expiry, token age or algorithm         |
| "The sign-in token has no email"        | The email is missing or lives in another claim — set `JWT_AUTH_EMAIL_CLAIM`                                |
| "This email domain is not authorized"   | The email domain is not in `JWT_AUTH_DOMAINS`                                                              |
| "not assigned to any nao access group"  | The groups claim is missing, or none of its groups appear in `JWT_AUTH_GROUP_NAO_ROLE_MAPPING`             |
| "A nao account already uses this email" | An existing account has the same email and the token is not marked verified — send `email_verified: true`  |
| Login page keeps asking for a password  | JWT sign-in is disabled, or the license lacks the `sso` feature                                            |
