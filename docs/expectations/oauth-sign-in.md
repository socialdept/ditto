# OAuth sign-in

The OAuth scenarios sign in as a loopback client (`http://localhost`, redirecting to `http://127.0.0.1/callback`), with PKCE and a DPoP key, as a native app does. PAR, the token endpoint, revocation and the XRPC calls are protocol, so they are recorded and compared. Signing in and consenting happen on the server's own pages, which no spec describes, so the PDS says how to get through them, under `oauth` in its [.ditto.yml](ditto-yml.md). ditto plays that part like a browser, unrecorded, and takes the authorization code from where it ends. The reference and the partner use the reference's own, written the same way in [`src/reference-sign-in.yml`](../../src/reference-sign-in.yml).

A candidate without one skips the scenarios that sign in. The metadata and PAR checks still run.

## Steps

A list of requests under `sign-in.steps`, each a `get` or a `post` of a path on the PDS, with an optional `form` or `json` body and `headers`. ditto keeps cookies and never follows redirects itself, so each step names where it goes next. This is Cocoon's:

```yaml
oauth:
  sign-in:
    steps:
      # Not signed in, so the authorize page sends the browser to the sign-in form.
      - get: '{oauth.authorize_url}'
      - post: '{response.location}'
        form: { username: '{account.handle}', password: '{account.password}', query_params: '{response.location.query}' }
      # Signing in sends it back to the consent page.
      - get: '{response.location}'
      - post: /oauth/authorize
        form: { request_uri: '{oauth.request_uri}', accept_or_reject: '{oauth.consent}' }
```

## Values

Every value starts with where it comes from:

| Value | Meaning |
| --- | --- |
| `{account.handle}`, `{account.did}`, `{account.password}` | The account signing in. |
| `{oauth.issuer}` | The PDS's issuer URL from its metadata. |
| `{oauth.client_id}`, `{oauth.request_uri}` | From the authorization request, spelled as OAuth spells them. |
| `{oauth.authorize_url}` | The authorize page with `client_id` and `request_uri`, as the app opens it. |
| `{oauth.consent}` | `accept`, or `reject` for the scenario that refuses. |
| `{response.location}`, `{response.location.query}` | Where the previous step's answer redirects, and that query without the `?`. |
| `{response.body.PATH}` | A field of the previous step's JSON answer, such as `{response.body.account.did}`. |
| `{cookie.NAME}` | A cookie the PDS set at any point in the sign-in. |

## Encoding, consent and the callback

Add `|urlencode` to encode a value for a query string, as in `{account.handle|urlencode}`. `when: accept` or `when: reject` runs a step for one consent only. The sign-in ends at the last step's redirect, or at `sign-in.callback` when that names the URL, such as `callback: '{response.body.url}'`. Its query carries `code`, `state` and `iss`, or `error`. An unknown value or filter is refused when the `.ditto.yml` is read. A step that answers 400 or more, or a value with nothing to fill it, stops the sign-in with the step's number.

## A module

For a sign-in steps cannot express, `sign-in.module` names a TypeScript file, relative to the `.ditto.yml`, and the image carries it beside it:

```yaml
oauth:
  sign-in:
    module: ./ditto-sign-in.ts
```

```ts
export default async function signIn(o) {
  // o.account and o.oauth hold the same values steps name: o.account.handle, o.oauth.authorizeUrl and so on.
  // o.fetch keeps cookies, takes paths or the server's public URLs and never follows redirects.
  const page = await o.fetch(o.oauth.authorizeUrl)
  // ...sign in and consent...
  return callbackUrl
}
```

It returns the callback URL.

> [!WARNING]
> ditto runs the module's code. Only use one with a PDS whose code you trust, such as your own.
