# 19. Transport and GPS Integration

Modules: [M031](02-modules/d-operations.md#m031-transport-management), [M085](02-modules/i-advanced.md#m085-gps--live-vehicle-tracking). Operational flow: [WF-13](32-mandatory-workflows.md#wf-13-transport-routes-vehicle-and-student-allocation).

> No GPS hardware or provider has been selected or tested. This is the design; hardware verification is a Phase 5 entry task (OD-09).

## 1. Position sources

| Option | How | Strengths | Weaknesses | Position |
|---|---|---|---|---|
| A. Driver app | Background location from the Expo app while a trip is live | No hardware cost; works for a pilot | Depends on the driver's phone, battery and OS background limits | Launch default |
| B. Vehicle GPS units + Traccar | Units report to a self-hosted [Traccar](https://github.com/traccar/traccar) server (Apache-2.0), which forwards positions to the ERP | Supports many device protocols; independent of drivers | Hardware cost; one more service to run | Recommended once the fleet is committed |
| C. Vendor cloud | Existing tracker vendor pushes or exposes an API | Reuses installed hardware | Vendor-specific adapter; data terms vary | If buses already carry trackers |

All three feed the same ingestion endpoint through a small adapter, so switching later does not touch the rest of the system.

## 2. Architecture

```mermaid
flowchart LR
  A[Driver app] -->|positions while LIVE| I[POST /ingest/vehicle-positions]
  B[GPS units] --> T[Traccar] -->|forward| I
  C[Vendor cloud] -->|adapter| I
  I --> V{Trip LIVE for<br/>this vehicle?}
  V -- No --> X[Discard]
  V -- Yes --> R[(Redis: latest position per trip)]
  V -- Yes --> Q[Batch writer] --> P[(vehicle_positions<br/>daily partitions, 90 days)]
  R --> S[Socket.IO room trip:id]
  S --> M[Fleet map]
  S --> G[Authorised guardians]
  R --> E[Approach and speed rules] --> N[Notification engine]
```

## 3. Live view sequence

```mermaid
sequenceDiagram
  participant G as Guardian app
  participant A as API
  participant D as PostgreSQL
  participant R as Redis

  G->>A: open tracking for child X
  A->>D: active allocation for X on today's LIVE trip? guardian linked?
  alt not allowed or no live trip
    A-->>G: 404 or "Bus is not running now"
  else allowed
    A->>R: read latest position
    A-->>G: position + socket subscription to trip:id
    loop until trip ends
      A-->>G: trip.position
    end
    A-->>G: trip.status COMPLETED, unsubscribed
  end
```

## 4. Ingestion contract

| Field | Rule |
|---|---|
| `vehicleId` or device reference | Must map to an active vehicle |
| `recordedAt` | Device time; points older than 10 minutes are stored but not broadcast |
| `lat`, `lng` | Valid ranges; points with accuracy worse than 100 m are dropped |
| `speedKmph` | Optional |
| Frequency | One point per 10 s while moving, one per 60 s while stationary |

## 5. Derived events

| Event | Rule (defaults, configurable) |
|---|---|
| Approaching stop | Bus within 1 km or 5 min of the child's stop; once per stop per trip |
| Delayed | Trip not at first stop 15 min after scheduled time |
| Signal lost | No point for 5 min while `LIVE`; alert to Transport Manager |
| Speeding | > 50 km/h for more than 30 s; alert to Transport Manager only |
| Route deviation (later) | > 500 m from route polyline for > 3 min |

## 6. Maps

- Rendering: [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) on web and a MapLibre-compatible React Native map component on mobile.
- Tiles: a commercial tile provider with terms that permit this use. The public OpenStreetMap tile servers are not to be used for production traffic.
- Road-distance ETA is not promised at launch; the parent screen shows position and stops. [OSRM](https://github.com/Project-OSRM/osrm-backend) is the candidate if ETA is added later.

## 7. Privacy rules

1. No position is collected outside a `LIVE` trip.
2. Guardians see only the bus carrying their child, only during that trip.
3. History is kept 90 days for incident review and then dropped by partition.
4. Staff access to trip replay is permission-gated and audited.
5. Driver location tracking is disclosed to drivers in writing and in the app.

## 8. Safety design choices

- A trip cannot be completed while any allocated student is neither boarded/alighted nor explicitly resolved.
- Drop trips end with a mandatory "bus checked, no child on board" confirmation.
- Vehicles with expired fitness, insurance or permit cannot be assigned.
- The ERP's tracking is informational. It is not a certified emergency-response system, and any statutory school-bus equipment requirements (e.g. AIS-140 devices, speed governors) remain the school's responsibility.

## 9. Capacity

30 buses at one point per 10 s is 3 writes/s and about 130,000 rows per school day. Peak viewers are estimated at 1,500 sockets in the 45 minutes after dismissal; this is a named k6 scenario in [26](26-performance-and-scalability.md).
