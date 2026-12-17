# Web context boundaries

The canonical [Blueprint frontend architecture](https://github.com/nexa-suite/blueprint/blob/main/01-shared/architecture/frontend-application-architecture.md)
and [strategic context map](https://github.com/nexa-suite/blueprint/blob/main/01-shared/domain/strategic-ddd/context-map.md)
own domain vocabulary and authority. This document describes local source
organization; it does not declare complete Product coverage or deployed behavior.

## Current source layout

Both applications organize context-specific application state and presentation
under `src/app/contexts`. Shared transport adapters and contracts use matching
folders under `libs/nexa-api/src/lib/contexts`.

| Context folder | Platform source | Portal source |
| --- | --- | --- |
| `tenant-access-governance` | Access, registration and governance | Access and session |
| `customer-buyer-relationships` | Customer accounts and addresses | Buyer eligibility |
| `catalog-commercial-policy` | Catalog consultation and management | Buyer catalog |
| `sales-commitment` | Sales requests and orders | Purchase requests and orders |
| `inventory-availability` | Inventory presentation | No dedicated context folder |
| `fulfillment-delivery` | Fulfillment and dispatch presentation | Buyer delivery tracking |
| `credit-receivables` | Credit configuration | Buyer credit and receivables |
| `payments` | Wallet refunds | Wallet and payments |
| `business-documents` | Business document access | Buyer document access |

The absence of a dedicated Notifications or Business Traceability module is not
a statement about API coverage. Folder presence is not evidence of feature
completeness or acceptance.

Cross-context read compositions live under `libs/nexa-api/src/lib/queries`,
including operations, fulfillment readiness and reference data. Platform's
`features/operations` composes an operational view without acquiring authority
over the contributing contexts. App shells and core configuration remain outside
business-context folders.

## Dependency and authority rules

- Applications consume shared libraries through public APIs and do not import one another.
- Contexts expose explicit public APIs; private feature state and components are not shared across contexts.
- HTTP access goes through the shared transport. UI code does not duplicate server authorization, pricing, credit or fulfillment rules.
- Tenant/Workspace scope, Buyer eligibility and capability checks remain server-authoritative.
- Shared UI owns presentation and accessibility primitives; context application code owns command and projection state.
- Use contract-required correlation, version and idempotency values consistently. A composed query does not create a new domain owner.

`npm run validate:architecture` checks source boundaries and browser session
constraints. `npm run validate:design` also checks design-token consistency.
Browser integration requires the matching local API contracts and real scoped
fixtures; compilation alone does not verify those flows.
