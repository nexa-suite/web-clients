import type {
  DispatchReadinessResponse,
  LogisticsOperationsDashboardResponse,
  WarehouseInventoryLotResponse,
} from '@nexa/api';
import {
  classifyWarehouseLots,
  describeMissingToAdvance,
  resolveOperationsCapabilityMode,
  toDispatchAlerts,
  toDispatchKpiCards,
  toDispatchWorkRows,
  toOperationsMetricViewModels,
} from './operations-overview.models';

describe('toOperationsMetricViewModels', () => {
  const response: LogisticsOperationsDashboardResponse = {
    readyForOperations: 1,
    preparing: 2,
    assigned: 3,
    scheduled: 4,
    readyForRoute: 5,
    inRoute: 6,
    incidents: 7,
    deliveredToday: 8,
    temperatureAlerts: 9,
    podPending: 10,
    reservationsReady: 11,
  };

  it('maps server-owned values to a fixed presentation projection without deriving totals', () => {
    const metrics = toOperationsMetricViewModels(response);

    expect(metrics.map(({ id }) => id)).toEqual([
      'readyForOperations',
      'preparing',
      'assigned',
      'scheduled',
      'readyForRoute',
      'inRoute',
      'incidents',
      'deliveredToday',
      'temperatureAlerts',
      'podPending',
      'reservationsReady',
    ]);
    expect(metrics.map(({ value }) => value)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });

  it('preserves zero values and rejects incomplete or invalid count responses', () => {
    expect(toOperationsMetricViewModels({
      ...response,
      readyForOperations: 0,
    }).at(0)?.value).toBe(0);

    expect(() => toOperationsMetricViewModels({
      ...response,
      incidents: -1,
    })).toThrow('The operational overview response is incomplete.');
    expect(() => toOperationsMetricViewModels({
      ...response,
      preparing: Number.NaN,
    })).toThrow('The operational overview response is incomplete.');
  });

  it('separates dispatch and warehouse capabilities strictly from granted permissions', () => {
    expect(resolveOperationsCapabilityMode(['dispatch.read', 'logistics.read'], true)).toBe('dispatch');
    expect(resolveOperationsCapabilityMode(['inventory.read', 'fulfillment.read'], true)).toBe('warehouse');
    expect(resolveOperationsCapabilityMode(['inventory.read', 'dispatch.read'], true)).toBe('combined');
    expect(resolveOperationsCapabilityMode(undefined, false)).toBe('dispatch');
  });

  it('builds dispatch KPI cards and classifies critical and FEFO warehouse lots', () => {
    const kpis = toDispatchKpiCards(response, '/fulfillment-delivery');
    expect(kpis).toHaveLength(4);
    expect(kpis[0].value).toBe(3); // 1 + 2
    expect(kpis[1].value).toBe(18); // 3 + 4 + 5 + 6

    const nowMs = Date.parse('2026-12-01T00:00:00Z');
    const lots: WarehouseInventoryLotResponse[] = [
      {
        id: 'lot-1',
        warehouseId: 'wh-1',
        zoneId: 'z-1',
        catalogItemId: 'cat-1',
        batchNumber: 'LOT-CRIT',
        expirationDate: '2026-12-20',
        receivedAt: '2026-11-01T00:00:00Z',
        onHand: 10,
        reserved: 10,
        available: 0,
        unit: 'kg',
        status: 'AVAILABLE',
        version: 1,
        skuId: null,
        productionDate: null,
      },
      {
        id: 'lot-2',
        warehouseId: 'wh-1',
        zoneId: 'z-1',
        catalogItemId: 'cat-2',
        batchNumber: 'LOT-FEFO',
        expirationDate: '2026-12-10',
        receivedAt: '2026-11-01T00:00:00Z',
        onHand: 15,
        reserved: 0,
        available: 15,
        unit: 'kg',
        status: 'AVAILABLE',
        version: 1,
        skuId: null,
        productionDate: null,
      },
    ];
    const classified = classifyWarehouseLots(lots, nowMs);
    expect(classified.criticalLots).toHaveLength(1);
    expect(classified.fefoLots).toHaveLength(2);
    expect(classified.alerts[0].title).toContain('LOT-CRIT');
    expect(classified.alerts[1].badge.label).toBe('9d left');
  });

  it('describes concrete missing steps to advance blocked dispatch orders', () => {
    const baseItem: DispatchReadinessResponse = {
      orderNumber: 'SO-3001',
      customerName: 'Cliente Norte',
      priority: 'HIGH',
      subjectKind: 'SALES_ORDER',
      fulfillmentId: 'ful-3001',
      fulfillmentVersion: 1,
      fulfillmentStatus: 'PICKING',
      physicalAllocationId: 'pa-1',
      physicalAllocationStatus: 'RESERVED',
      physicalAllocationVersion: 1,
      deliveryId: null,
      deliveryStatus: null,
      deliveryVersion: null,
      windowStart: null,
      windowEnd: null,
      windowSource: null,
      allocationComplete: false,
      pickingComplete: false,
      pickingEvidenceComplete: false,
      ready: false,
      reasons: ['PHYSICAL_ALLOCATION_NOT_CURRENT', 'PICKING_EVIDENCE_INCOMPLETE'],
      lines: [],
      asOf: '2026-12-02T12:00:00Z',
    };

    expect(describeMissingToAdvance(baseItem)).toEqual([
      'Update physical stock allocation',
      'Complete warehouse picking evidence',
      'Schedule delivery window',
    ]);

    expect(
      describeMissingToAdvance({
        ...baseItem,
        allocationComplete: true,
        pickingComplete: true,
        pickingEvidenceComplete: true,
        windowStart: '2026-12-02T15:00:00Z',
        reasons: ['FULFILLMENT_NOT_READY_FOR_DISPATCH', 'COLD_CHAIN_SEAL_PENDING'],
      }),
    ).toEqual([
      'Finish warehouse staging before dispatch',
      'Resolve cold chain seal pending',
    ]);

    expect(
      describeMissingToAdvance({
        ...baseItem,
        allocationComplete: true,
        pickingComplete: true,
        pickingEvidenceComplete: true,
        windowStart: '2026-12-02T15:00:00Z',
        deliveryId: null,
        ready: true,
        reasons: [],
      }),
    ).toEqual(['Assign driver and confirm dispatch']);
  });

  it('sorts !ready dispatch rows before ready rows by priority and populates missingSteps', () => {
    const base: DispatchReadinessResponse = {
      orderNumber: 'SO-1',
      customerName: 'Customer',
      priority: 'NORMAL',
      subjectKind: 'SALES_ORDER',
      fulfillmentId: 'ful-base',
      fulfillmentVersion: 1,
      fulfillmentStatus: 'STAGED',
      physicalAllocationId: 'pa-1',
      physicalAllocationStatus: 'RESERVED',
      physicalAllocationVersion: 1,
      deliveryId: 'del-1',
      deliveryStatus: 'READY_FOR_ROUTE',
      deliveryVersion: 1,
      windowStart: '2026-12-02T15:00:00Z',
      windowEnd: '2026-12-02T17:00:00Z',
      windowSource: 'SCHEDULED',
      allocationComplete: true,
      pickingComplete: true,
      pickingEvidenceComplete: true,
      ready: true,
      reasons: [],
      lines: [],
      asOf: '2026-12-02T12:00:00Z',
    };

    const rows = toDispatchWorkRows([
      { ...base, fulfillmentId: 'ready-high', orderNumber: 'SO-READY-H', priority: 'HIGH', ready: true, deliveryId: null },
      { ...base, fulfillmentId: 'blocked-low', orderNumber: 'SO-BLK-L', priority: 'LOW', ready: false, allocationComplete: false, windowStart: null, reasons: ['PHYSICAL_ALLOCATION_NOT_CURRENT'] },
      { ...base, fulfillmentId: 'blocked-high', orderNumber: 'SO-BLK-H', priority: 'HIGH', ready: false, pickingEvidenceComplete: false, reasons: ['PICKING_EVIDENCE_INCOMPLETE'] },
      { ...base, fulfillmentId: 'ready-normal', orderNumber: 'SO-READY-N', priority: 'NORMAL', ready: true, deliveryId: 'del-9' },
    ]);

    expect(rows.map((row) => row.code)).toEqual([
      'SO-BLK-H',
      'SO-BLK-L',
      'SO-READY-H',
      'SO-READY-N',
    ]);
    expect(rows[0].needsAttention).toBe(true);
    expect(rows[0].missingSteps).toEqual(['Complete warehouse picking evidence']);
    expect(rows[1].needsAttention).toBe(true);
    expect(rows[1].metaText).toBe('Window not scheduled');
    expect(rows[1].missingSteps).toEqual([
      'Update physical stock allocation',
      'Schedule delivery window',
    ]);
    expect(rows[2].needsAttention).toBe(false);
    expect(rows[2].missingSteps).toEqual(['Assign driver and confirm dispatch']);
    expect(rows[3].needsAttention).toBe(false);
    expect(rows[3].missingSteps).toEqual([]);

    const alerts = toDispatchAlerts(
      { ...response, incidents: 0, temperatureAlerts: 0, podPending: 0 },
      [
        {
          ...base,
          fulfillmentId: 'blocked-alert',
          orderNumber: 'SO-BLK-1',
          ready: false,
          allocationComplete: false,
          windowStart: null,
          reasons: ['PHYSICAL_ALLOCATION_NOT_CURRENT'],
        },
      ],
      '/fulfillment-delivery',
    );
    expect(alerts[0].description).toBe(
      'Update physical stock allocation · Schedule delivery window',
    );
  });
});
