# 26. Performance and Scalability Requirements

## 1. Load profile (assumption A-03)

| Dimension | Design load | Must hold without redesign |
|---|---|---|
| Students | 2,500 | 5,000 |
| Guardian accounts | 4,000 | 8,000 |
| Employees | 250 | 500 |
| Attendance rows per year | ~600,000 | ~1,200,000 |
| Buses reporting position | 30 | 60 |
| Files | ~500 GB after 5 years | 2 TB |

The traffic is spiky and predictable. The peaks that matter are:

| Peak | When | Shape |
|---|---|---|
| Attendance submission | 08:00–09:15 school days | ~100 registers in 30 min, then absence alerts fan out |
| Dismissal tracking | 14:30–15:30 | Up to 1,500 concurrent sockets |
| Result publication | A few times a year | Up to 3,000 parents within 10 min of a push notification |
| Fee due date | Monthly | Payment traffic concentrated in the last 48 h |
| Digital assessment start | Scheduled | 300 students starting within 1 min |

## 2. Targets

| Metric | Target |
|---|---|
| API reads, p95 | < 400 ms |
| API writes, p95 | < 800 ms |
| Error rate under design peak | < 0.5% |
| Student search | < 500 ms at 5,000 students |
| Attendance submit (40 students) | < 1 s server time |
| Parent home, mobile on 4G | < 2 s |
| Admin dashboard, warm | < 1.5 s |
| Safety notification: commit → provider accepted | < 10 s |
| Bus position: device fix → parent screen, median | < 15 s |
| Report cards: 2,500 PDFs | < 30 min |
| Invoice run: 2,500 students | < 10 min |
| Year rollover: 2,500 students | < 10 min |

## 3. How the targets are met

| Concern | Approach |
|---|---|
| Heavy work in requests | PDFs, exports, imports, bulk notifications and invoice runs run in the worker |
| N+1 queries | Use cases declare their Prisma `include`/`select`; integration tests assert query counts on list endpoints |
| Large lists | Cursor pagination, max 100 rows, indexes from [11 §6](11-database-relationships-and-constraints.md#6-indexing) |
| Dashboards and analytics | Nightly `metric_snapshots` and short-TTL Redis cache; no live aggregation over years of data |
| Time-series growth | Daily partitions for bus positions, monthly for audit and login events |
| Connection limits | Bounded pool per task in the `pg` driver adapter; pool size × max tasks kept under the RDS connection limit |
| Websocket fan-out | Socket.IO Redis adapter; one broadcast per position per trip room |
| Bulk messaging | Separate low-priority queue with rate limiting so announcements cannot delay OTPs or safety alerts |
| Public website spikes | Static caching and CloudFront; website traffic does not reach the database on cache hits |

## 4. k6 scenarios

| ID | Scenario | Pass condition |
|---|---|---|
| P-01 | 100 teachers submit attendance over 10 min | p95 < 800 ms, zero lost records |
| P-02 | 3,000 parents open a published report card in 10 min | p95 < 800 ms, error < 0.5% |
| P-03 | 30 vehicles at 1 position / 10 s with 1,500 socket viewers for 45 min | Median broadcast lag < 2 s server-side, stable memory |
| P-04 | 300 students start one assessment in 60 s and autosave every 20 s | No lost acknowledged answers, p95 < 800 ms |
| P-05 | 500 online payment confirmations + duplicate webhooks in 15 min | Exactly one capture per payment |
| P-06 | Invoice run for 5,000 students while P-01 runs | Invoice run completes; P-01 targets still hold |
| P-07 | 100,000-row export while normal traffic runs | API p95 unaffected by more than 10% |

## 5. Scaling path, in order

1. Add `api` and `worker` tasks (stateless).
2. Increase RDS instance class.
3. Add an RDS read replica for reports.
4. Partition `attendance_records` by academic year.
5. Archive closed academic years' high-volume rows to cold storage with read-on-demand.

Nothing beyond this list is expected to be needed for one school. Sharding, microservices and search clusters are explicitly not planned.

## 6. Availability

| Window | Target |
|---|---|
| Monthly, all hours | 99.5% |
| School days 07:00–17:00 IST | 99.9% |
| Planned maintenance | Outside school hours, announced 48 h ahead |

## 7. Client budgets

Web budgets are in [08 §10](08-frontend-architecture-and-pages.md#10-performance-budgets). Mobile: cold start to usable home < 3 s on a mid-range Android phone; offline screens open with no network dependency.
