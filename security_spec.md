# Aurix Gold Firestore Security Specification

## 1. Data Invariants
1. A `profiles/{uid}` document can only be created, read, or updated by `request.auth.uid == uid`, and `data.uid` must equal `uid`.
2. A `profiles/{uid}/journal/{entryId}` document belongs exclusively to `{uid}`, requires the parent `profiles/{uid}` document to exist with `uid == request.auth.uid`, and cannot change `uid`, `signalId`, or `createdAt` after creation. Once `status` reaches a terminal outcome (`TP2_HIT`, `SL_HIT`, `EXPIRED`, `SETTLED`), `status`, `outcomePoints`, and `rMultiple` are locked against modification.
3. A `profiles/{uid}/candle_cache/{feedId}` document belongs exclusively to `{uid}`, requires `feedId` to match one of the 6 XAU/USD or XAG/USD feeds, and bounds `bars.size() <= 2500` to protect document limits.
4. All document IDs (`uid`, `entryId`, `feedId`) must match `^[a-zA-Z0-9_-]+$` and be <= 128 characters.
5. All `createdAt`, `updatedAt`, and `syncedAt` timestamps must equal `request.time`.

## 2. Dirty Dozen Adversarial Payloads
1. **Cross-user profile read**: User B attempts `get(/profiles/userA)`. Expected: `PERMISSION_DENIED`.
2. **Identity spoofing on profile create**: User A creates `/profiles/userA` with `{ uid: "userB", ... }`. Expected: `PERMISSION_DENIED`.
3. **Shadow field injection on profile**: User A creates `/profiles/userA` with `{ ..., isAdmin: true }`. Expected: `PERMISSION_DENIED`.
4. **Client timestamp forgery on profile**: User A creates `/profiles/userA` with `createdAt: Timestamp(2020-01-01)`. Expected: `PERMISSION_DENIED`.
5. **Immutable field mutation on profile update**: User A updates `/profiles/userA` changing `uid` or `createdAt`. Expected: `PERMISSION_DENIED`.
6. **Oversized bio / URL poisoning**: User A writes `bio` > 280 chars or `avatarUrl` > 500 chars. Expected: `PERMISSION_DENIED`.
7. **Journal orphaned write without parent profile**: User A writes `/profiles/userA/journal/j1` when `/profiles/userA` does not exist. Expected: `PERMISSION_DENIED`.
8. **Journal non-metal pair injection**: User A writes `/profiles/userA/journal/j1` with `pair: "GBP/USD"`. Expected: `PERMISSION_DENIED`.
9. **Journal terminal status bypass**: User A updates a `TP2_HIT` journal entry to `ACTIVE` or modifies `outcomePoints`. Expected: `PERMISSION_DENIED`.
10. **Journal cross-user list scraping**: User B executes `list` on `/profiles/userA/journal`. Expected: `PERMISSION_DENIED`.
11. **Candle cache invalid feedId**: User A writes `/profiles/userA/candle_cache/EUR_USD_1h`. Expected: `PERMISSION_DENIED`.
12. **Candle cache unbounded array poisoning**: User A writes `/profiles/userA/candle_cache/XAU_USD_1h` with `bars.size() > 2500`. Expected: `PERMISSION_DENIED`.
