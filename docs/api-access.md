# API access needed by the ski reservations site

[ski.mitoc.org](https://ski.mitoc.org) lets members request backcountry skis, splitboards and boots, and records approved
reservations in the gear database. Its server currently signs in there with an admin's `sessionid` cookie,
which expires and carries all of that person's permissions. A long-lived token limited to these endpoints would replace it.

All calls come from the server. The token is stored encrypted and never reaches a browser.

## Gear database (`https://mitoc-gear.mit.edu`)

| Method | Path                             | Query                          | Used for                                                                    |
| ------ | -------------------------------- | ------------------------------ | --------------------------------------------------------------------------- |
| GET    | `/api/v1/gear-types/`            |                                | Finding the ski, splitboard, boot and skin types                            |
| GET    | `/api/v1/gear/`                  | `gearTypes`, `retired`, `page` | Listing gear of those types                                                 |
| GET    | `/api/v1/approvals/`             | `past`, `page`                 | Seeing what's reserved, including approvals made by hand                    |
| DELETE | `/api/v1/approvals/{id}/`        |                                | Cancelling a reservation, or replacing it after a gear swap                 |
| GET    | `/api/v1/people/`                | `q`                            | Checking who may sign in, by primary email address; finding a renter        |
| GET    | `/api/v1/people/{id}/`           |                                | Current email address, membership, waiver and frequent flyer check expiry   |
| GET    | `/api/v1/people/{id}/approvals/` | `past`, `page`                 | Confirming that a new approval was saved, and filling gaps in the full list |
| POST   | `/api/v1/people/{id}/approvals/` |                                | Approving a reservation                                                     |

The POST and DELETE are the only writes. The site only deletes approvals that it created itself.

- **Restricted gear:** the token has to be allowed to approve it.
- **Attribution:** approvals are currently recorded under the name of the admin whose session is used. A service account
  would be clearer. The approval's note already says which admin approved it.

These two are only needed for session cookies, and could be dropped with a token:

| Method | Path                      | Used for                                                                    |
| ------ | ------------------------- | --------------------------------------------------------------------------- |
| GET    | `/api/v1/auth/csrf/`      | The CSRF token that session-based writes require                            |
| GET    | `/api/v1/auth/logged-in/` | Checking that the session works and its account can approve restricted gear |

## Questions for whoever issues the token

1. How is the token sent (for example, `Authorization: Bearer …`)?
2. Does it expire, and how is it renewed or revoked?
3. Do writes with it still need a CSRF token?
4. Are there rate limits? The connection is checked every 30 minutes. Gear and approvals are cached for a few minutes
   while people browse, but fetched again before every change.
