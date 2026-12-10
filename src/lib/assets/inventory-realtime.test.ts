import { describe, expect, it } from 'vitest';
import {
  CUSTODIAN_MODIFY_EXISTENCE_FACTS,
  CUSTODIAN_MODIFY_FACT_LABELS,
  MAX_INVENTORY_LINE_PHOTOS,
  type HandoverEvidencePhoto,
  type HandoverFormDetail,
  type HandoverLineItem,
  type InventoryRealtimePatchEvent,
} from './inventory-form-constants';
import { buildInventoryPhotoUrls, isServablePhotoScan } from './inventory-photos';
import {
  extractSummaryFromDetail,
  publishInventoryRealtimeSignal,
  sanitizeHandoverLineForViewer,
  subscribeInventoryRealtime,
  type InventoryRealtimeSignal,
} from './inventory-realtime';
import {
  applyRealtimePatchToDetail,
  applyRealtimePatchToSummaries,
  hasCustodianUpdateAfterInspector,
} from './use-inventory-realtime';

const SAMPLE_BATCH_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeSampleLine(overrides: Partial<HandoverLineItem> = {}): HandoverLineItem {
  return {
    id: '11111111-1111-4111-8111-111111111101',
    batchId: SAMPLE_BATCH_ID,
    lineNo: 1,
    assetId: '22222222-2222-4222-8222-222222222201',
    assetTag: 'FA-2026-001',
    physicalQuantity: 1,
    evidencePhotos: [],
    state: {
      assetName: '高階工程筆電',
      itemKind: '資訊設備',
      description: 'MacBook Pro 16 / SN-001',
      bookQuantity: 1,
      unit: '台',
      originalLocation: '3F 研發部座位 A12',
      originalStatus: 'in_custody',
      originalCustodianId: 'emp-cust-1',
      originalCustodianName: '王小明',
      locationAction: 'agree_current',
      confirmedLocation: '3F 研發部座位 A12',
      changeType: 'none',
      confirmedStatus: 'in_custody',
      existenceFact: 'exists',
      custodianNote: '',
      inspectorNote: '',
      custodianConfirmed: false,
      custodianConfirmedAt: null,
      custodianConfirmedById: null,
      custodianConfirmedByName: null,
      custodianUpdatedAt: null,
      inspectorConfirmed: false,
      inspectorConfirmedAt: null,
      inspectorConfirmedById: null,
      inspectorConfirmedByName: null,
    },
    ...overrides,
  };
}

function makeSampleDetail(lines: HandoverLineItem[]): HandoverFormDetail {
  return {
    id: SAMPLE_BATCH_ID,
    formNumber: 'INV-20261209-001',
    label: '2026 年度財產清點單',
    status: 'open',
    custodianEmployeeId: 'emp-cust-1',
    custodianEmployeeCode: 'E101',
    custodianName: '王小明',
    custodianDepartmentName: '研發部',
    inspectorEmployeeId: 'emp-insp-1',
    inspectorEmployeeCode: 'E001',
    inspectorName: '林總務',
    scheduledAt: '2026-12-09T14:00',
    meetingLocation: '3F 研發部現場',
    instructions: '請確認名下財產',
    dispatchedAt: '2026-12-09T09:00:00.000Z',
    lockedAt: null,
    totalLines: lines.length,
    custodianConfirmedLines: 0,
    inspectorConfirmedLines: 0,
    bothConfirmedLines: 0,
    allLinesConfirmedByBoth: false,
    photoCount: 0,
    voided: false,
    voidedAt: null,
    voidReason: null,
    lines,
    canActAsCustodian: false,
    canActAsInspector: true,
  };
}

describe('Asset Inventory Real-time Push & Evidence Photo Domain', () => {
  it('supports zero-polling pub/sub with eventId deduplication and clean unsubscribe', async () => {
    const received: InventoryRealtimeSignal[] = [];
    const unsubscribe = subscribeInventoryRealtime((sig) => {
      received.push(sig);
    });

    try {
      const sig1 = await publishInventoryRealtimeSignal({
        eventId: 'evt-dedup-001',
        kind: 'photo_uploaded',
        batchId: SAMPLE_BATCH_ID,
        formNumber: 'INV-20261209-001',
        actorId: 'emp-cust-1',
        actorName: '王小明',
        actorRole: 'custodian',
        summaryText: '王小明上傳了「FA-2026-001」的位置佐證照片',
        changedLineIds: ['11111111-1111-4111-8111-111111111101'],
        changedAssetTags: ['FA-2026-001'],
      });

      // Duplicate eventId (e.g. echoed back by PG LISTEN on same node) must be ignored
      await publishInventoryRealtimeSignal({
        ...sig1,
      });

      expect(received).toHaveLength(1);
      expect(received[0]?.kind).toBe('photo_uploaded');
      expect(received[0]?.changedAssetTags).toEqual(['FA-2026-001']);
    } finally {
      unsubscribe();
    }

    await publishInventoryRealtimeSignal({
      kind: 'lines_updated',
      batchId: SAMPLE_BATCH_ID,
      formNumber: 'INV-20261209-001',
      actorId: 'emp-cust-1',
      actorName: '王小明',
      actorRole: 'custodian',
      summaryText: '已退訂後不應再收到',
      changedLineIds: [],
      changedAssetTags: [],
    });

    expect(received).toHaveLength(1);
  });

  it('surgically patches updated line items (off-site photo + missing status correction) without mutating untouched lines', () => {
    const baseLine = makeSampleLine();
    const line1 = makeSampleLine({
      id: '11111111-1111-4111-8111-111111111101',
      assetTag: 'FA-2026-001',
      physicalQuantity: 0,
      state: {
        ...baseLine.state,
        existenceFact: 'missing',
        custodianNote: '原座位未尋獲',
        custodianConfirmed: true,
        custodianConfirmedAt: '2026-12-09T10:00:00.000Z',
        custodianUpdatedAt: '2026-12-09T10:00:00.000Z',
        inspectorConfirmed: true,
        inspectorConfirmedAt: '2026-12-09T10:05:00.000Z',
      },
    });
    const line2Untouched = makeSampleLine({
      id: '11111111-1111-4111-8111-111111111102',
      lineNo: 2,
      assetTag: 'FA-2026-002',
      state: {
        ...baseLine.state,
        assetName: '27 吋外接螢幕',
      },
    });

    const initialDetail = makeSampleDetail([line1, line2Untouched]);

    const uploadedPhoto: HandoverEvidencePhoto = {
      id: '33333333-3333-4333-8333-333333333301',
      batchId: initialDetail.id,
      lineId: line1.id,
      fileName: 'lab-bench-proof.jpg',
      mimeType: 'image/jpeg',
      fileSizeBytes: 245_120,
      uploadedByEmployeeId: 'emp-cust-1',
      uploadedByName: '王小明',
      createdAt: '2026-12-09T10:12:00.000Z',
      previewUrl: `/api/assets/inventory-forms/${initialDetail.id}/lines/${line1.id}/photos/33333333-3333-4333-8333-333333333301?preview=1`,
      downloadUrl: `/api/assets/inventory-forms/${initialDetail.id}/lines/${line1.id}/photos/33333333-3333-4333-8333-333333333301`,
    };

    // Auditee finds the asset in B1 lab, uploads evidence photo, and corrects missing -> exists!
    const correctedLine1: HandoverLineItem = {
      ...line1,
      physicalQuantity: 1,
      evidencePhotos: [uploadedPhoto],
      state: {
        ...line1.state,
        locationAction: 'change_needed',
        changeType: 'location_change',
        confirmedLocation: 'B1 測試實驗室機櫃 C3',
        existenceFact: 'exists',
        custodianNote: '設備移至 B1 測試實驗室使用中，已附現場照片佐證',
        custodianUpdatedAt: '2026-12-09T10:12:30.000Z',
      },
    };

    const patch: InventoryRealtimePatchEvent = {
      eventId: 'evt-correct-001',
      kind: 'lines_updated',
      batchId: initialDetail.id,
      formNumber: initialDetail.formNumber,
      actorId: 'emp-cust-1',
      actorName: '王小明',
      actorRole: 'custodian',
      summaryText: '王小明即時修正了「FA-2026-001」的存在狀態與位置並附佐證照片',
      at: '2026-12-09T10:12:30.000Z',
      changedLineIds: [line1.id],
      changedAssetTags: ['FA-2026-001'],
      summary: {
        ...extractSummaryFromDetail(initialDetail),
        custodianConfirmedLines: 1,
        inspectorConfirmedLines: 1,
        bothConfirmedLines: 1,
        photoCount: 1,
      },
      updatedLines: [correctedLine1],
    };

    const nextDetail = applyRealtimePatchToDetail(initialDetail, patch);

    // Line 1 updated immediately with photo, new location, and corrected existence status
    expect(nextDetail.lines[0]?.evidencePhotos).toHaveLength(1);
    expect(nextDetail.lines[0]?.evidencePhotos[0]?.fileName).toBe('lab-bench-proof.jpg');
    expect(nextDetail.lines[0]?.state.existenceFact).toBe('exists');
    expect(nextDetail.lines[0]?.state.confirmedLocation).toBe('B1 測試實驗室機櫃 C3');
    expect(nextDetail.photoCount).toBe(1);

    // Untouched line preserves strict object identity so React doesn't disturb auditor's active focus
    expect(nextDetail.lines[1]).toBe(line2Untouched);

    // Detects that custodian updated line 1 AFTER inspector had previously confirmed it
    expect(hasCustodianUpdateAfterInspector(nextDetail.lines[0]!)).toBe(true);
    expect(hasCustodianUpdateAfterInspector(nextDetail.lines[1]!)).toBe(false);
  });

  it('sanitizes private inspectorNote when pushing SSE frames to non-inspector viewers', () => {
    const lineWithSecret = makeSampleLine({
      evidencePhotos: [
        {
          id: 'p1',
          batchId: SAMPLE_BATCH_ID,
          lineId: 'l1',
          fileName: 'site.jpg',
          mimeType: 'image/jpeg',
          fileSizeBytes: 1024,
          uploadedByEmployeeId: 'u1',
          uploadedByName: '王小明',
          createdAt: '2026-12-09T10:00:00.000Z',
          previewUrl: '/preview',
          downloadUrl: '/download',
        },
      ],
      state: {
        ...makeSampleLine().state,
        custodianNote: '借放會議室',
        inspectorNote: '內部稽核備註：待下週覆查帳卡',
      },
    });

    const forCustodian = sanitizeHandoverLineForViewer(lineWithSecret, false);
    expect(forCustodian.state.inspectorNote).toBe('');
    expect(forCustodian.state.custodianNote).toBe('借放會議室');
    expect(forCustodian.evidencePhotos).toHaveLength(1);

    const forInspector = sanitizeHandoverLineForViewer(lineWithSecret, true);
    expect(forInspector.state.inspectorNote).toBe('內部稽核備註：待下週覆查帳卡');
  });

  it('patches overview summaries list on live updates and prepends newly dispatched forms', () => {
    const detail = makeSampleDetail([makeSampleLine()]);
    const s1 = extractSummaryFromDetail(detail);

    const updatedSummary = {
      ...s1,
      custodianConfirmedLines: 1,
      photoCount: 2,
    };

    const afterUpdate = applyRealtimePatchToSummaries([s1], {
      eventId: 'e1',
      kind: 'photo_uploaded',
      batchId: s1.id,
      formNumber: s1.formNumber,
      actorId: 'u1',
      actorName: '王小明',
      actorRole: 'custodian',
      summaryText: '上傳佐證照片',
      at: '2026-12-09T11:00:00.000Z',
      changedLineIds: [],
      changedAssetTags: [],
      summary: updatedSummary,
    });
    expect(afterUpdate[0]?.photoCount).toBe(2);
    expect(afterUpdate[0]?.custodianConfirmedLines).toBe(1);

    const newSummary = {
      ...s1,
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      formNumber: 'INV-20261209-002',
    };
    const afterDispatch = applyRealtimePatchToSummaries(afterUpdate, {
      eventId: 'e2',
      kind: 'form_dispatched',
      batchId: newSummary.id,
      formNumber: newSummary.formNumber,
      actorId: 'u2',
      actorName: '林總務',
      actorRole: 'inspector',
      summaryText: '派發新清點單',
      at: '2026-12-09T11:05:00.000Z',
      changedLineIds: [],
      changedAssetTags: [],
      summary: newSummary,
    });
    expect(afterDispatch).toHaveLength(2);
    expect(afterDispatch[0]?.id).toBe(newSummary.id);
  });

  it('exposes existence correction options, photo limits, URLs, and scan guards', () => {
    expect(CUSTODIAN_MODIFY_EXISTENCE_FACTS).toContain('exists');
    expect(CUSTODIAN_MODIFY_EXISTENCE_FACTS).toContain('missing');
    expect(CUSTODIAN_MODIFY_FACT_LABELS.exists).toContain('物品存在');
    expect(MAX_INVENTORY_LINE_PHOTOS).toBe(5);

    const urls = buildInventoryPhotoUrls('batch-1', 'line-2', 'photo-3');
    expect(urls.previewUrl).toBe(
      '/api/assets/inventory-forms/batch-1/lines/line-2/photos/photo-3?preview=1'
    );
    expect(urls.downloadUrl).toBe(
      '/api/assets/inventory-forms/batch-1/lines/line-2/photos/photo-3'
    );

    expect(isServablePhotoScan('clean', { NODE_ENV: 'production' })).toBe(true);
    expect(isServablePhotoScan('infected', { NODE_ENV: 'development' })).toBe(false);
    expect(isServablePhotoScan('unscanned', { NODE_ENV: 'development' })).toBe(true);
    expect(isServablePhotoScan('unscanned', { NODE_ENV: 'production' })).toBe(false);
  });
});
