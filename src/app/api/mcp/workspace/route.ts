/**
 * ACCSYS Google Workspace & Office Model Context Protocol (MCP) Server
 *
 * Implements the MCP Streamable HTTP JSON-RPC 2.0 transport (`/api/mcp/workspace`)
 * exposing unified Google Docs / Word, Google Slides / PowerPoint, and Google Sheets / Excel tools:
 * - `google-docs-mcp`   (`docs_read_doc`, `docs_build_clickable_toc`, `docs_update_doc`)
 * - `google-slides-mcp` (`slides_read_presentation`, `slides_update_slide`, `slides_format_slide`)
 * - `google-sheets-mcp` (`sheets_get_spreadsheet`, `sheets_get_values`, `sheets_write_rows`)
 */

import { NextRequest, NextResponse } from 'next/server';
import { getCurrentEmployee } from '@/lib/auth/current-employee';
import { getSystemFeatureFlags } from '@/lib/feature-flags/service';
import { getCandidateDriveWriteTokens } from '@/lib/projects/drive-doc-writer';
import {
  docsMcpBuildClickableToc,
  docsMcpReadOutline,
  GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS,
  sheetsMcpWriteRows,
  slidesMcpFormatSlide,
  slidesMcpReadPresentation,
  slidesMcpUpdateSlide,
  WORKSPACE_MCP_TOOLS,
} from '@/lib/projects/google-workspace-mcp';

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function GET() {
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee().catch(() => null),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { error: 'feature_disabled', message: '專案助手功能目前於全公司系統授權中為未開放／已關閉狀態' },
      { status: 403 }
    );
  }

  return NextResponse.json({
    name: 'accsys-google-workspace-office-mcp',
    version: '1.0.0',
    protocolVersion: '2025-06-18',
    officialUpstreamEndpoints: GOOGLE_WORKSPACE_OFFICIAL_MCP_ENDPOINTS,
    tools: WORKSPACE_MCP_TOOLS,
  });
}

export async function POST(request: NextRequest) {
  const [employee, featureFlags] = await Promise.all([
    getCurrentEmployee().catch(() => null),
    getSystemFeatureFlags(),
  ]);
  if (!employee) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized' } },
      { status: 401 }
    );
  }
  if (!featureFlags.project_assistant) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32003, message: 'feature_disabled' } },
      { status: 403 }
    );
  }
  const userEmail = employee.email;

  let rpc: JsonRpcRequest;
  try {
    rpc = (await request.json()) as JsonRpcRequest;
  } catch {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      },
      { status: 400 }
    );
  }

  const rpcId = rpc.id ?? null;
  const method = rpc.method ?? '';

  if (method === 'initialize') {
    return NextResponse.json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        protocolVersion: '2025-06-18',
        serverInfo: {
          name: 'accsys-google-workspace-office-mcp',
          version: '1.0.0',
        },
        capabilities: {
          tools: { listChanged: false },
        },
      },
    });
  }

  if (method === 'notifications/initialized') {
    return new NextResponse(null, { status: 202 });
  }

  if (method === 'tools/list') {
    return NextResponse.json({
      jsonrpc: '2.0',
      id: rpcId,
      result: {
        tools: WORKSPACE_MCP_TOOLS.map((t) => ({
          name: t.name,
          description: `[${t.namespace}] ${t.description}`,
          inputSchema: t.inputSchema,
        })),
      },
    });
  }

  if (method === 'tools/call') {
    const toolName = String(rpc.params?.name ?? '');
    const args = (rpc.params?.arguments ?? {}) as Record<string, unknown>;

    try {
      switch (toolName) {
        case 'docs_read_doc': {
          const documentId = String(args.documentId ?? '');
          const outline = await docsMcpReadOutline({ documentId, userEmail });
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: JSON.stringify(outline, null, 2) }],
            },
          });
        }

        case 'docs_build_clickable_toc': {
          const documentId = String(args.documentId ?? '');
          const res = await docsMcpBuildClickableToc({
            driveFileId: documentId,
            userEmail,
            includeFigureToc: Boolean(args.includeFigureToc),
            normalizeParagraphFormat:
              typeof args.normalizeParagraphFormat === 'boolean'
                ? args.normalizeParagraphFormat
                : true,
            fontFamily: typeof args.fontFamily === 'string' ? args.fontFamily : undefined,
            fontSizePt: typeof args.fontSizePt === 'number' ? args.fontSizePt : undefined,
            lineSpacing: typeof args.lineSpacing === 'number' ? args.lineSpacing : undefined,
            paragraphIndentEm:
              typeof args.paragraphIndentEm === 'number' ? args.paragraphIndentEm : undefined,
          });
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
              isError: !res.updated,
            },
          });
        }

        case 'docs_update_doc': {
          const documentId = String(args.documentId ?? '');
          const requests = Array.isArray(args.requests) ? args.requests : [];
          const tokens = await getCandidateDriveWriteTokens(userEmail, {
            currentUserOnly: true,
          });
          for (const token of tokens) {
            const upRes = await fetch(
              `https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${token}`,
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ requests }),
                signal: AbortSignal.timeout(25_000),
              }
            ).catch(() => null);
            if (upRes?.ok) {
              const data = await upRes.json();
              return NextResponse.json({
                jsonrpc: '2.0',
                id: rpcId,
                result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
              });
            }
          }
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: 'Failed to execute docs.batchUpdate' }],
              isError: true,
            },
          });
        }

        case 'slides_read_presentation': {
          const presentationId = String(args.presentationId ?? '');
          const slides = await slidesMcpReadPresentation({
            presentationId,
            userEmail,
          });
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: JSON.stringify({ presentationId, slides }, null, 2) }],
              isError: slides.length === 0,
            },
          });
        }

        case 'slides_update_slide': {
          const presentationId = String(args.presentationId ?? '');
          const res = await slidesMcpUpdateSlide({
            driveFileId: presentationId,
            userEmail,
            slideNumber: typeof args.slideNumber === 'number' ? args.slideNumber : undefined,
            slideTitle: typeof args.slideTitle === 'string' ? args.slideTitle : '',
            bullets: Array.isArray(args.bullets) ? args.bullets.map(String) : [],
            speakerNotes: typeof args.speakerNotes === 'string' ? args.speakerNotes : undefined,
            mode: args.mode === 'add_slide' ? 'add_slide' : 'replace_slide',
          });
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
              isError: !res.updated,
            },
          });
        }

        case 'slides_format_slide': {
          const presentationId = String(args.presentationId ?? '');
          const applyToAllSlides = args.scope === 'deck';
          const fontSizeAction =
            args.fontSizeAction === 'decrease' || args.fontSizeAction === 'set'
              ? args.fontSizeAction
              : 'increase';
          const res = await slidesMcpFormatSlide({
            driveFileId: presentationId,
            userEmail,
            applyToAllSlides,
            slideNumber: typeof args.slideNumber === 'number' ? args.slideNumber : undefined,
            fontSizeAction,
            fontSizePt: typeof args.fontSizePt === 'number' ? args.fontSizePt : undefined,
            fontSizeDeltaPt: typeof args.fontDeltaPt === 'number' ? args.fontDeltaPt : undefined,
            fontFamily: typeof args.fontFamily === 'string' ? args.fontFamily : undefined,
            bold: typeof args.bold === 'boolean' ? args.bold : undefined,
          });
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
              isError: !res.updated,
            },
          });
        }

        case 'sheets_get_spreadsheet': {
          const spreadsheetId = String(args.spreadsheetId ?? '');
          const tokens = await getCandidateDriveWriteTokens(userEmail, {
            currentUserOnly: true,
          });
          for (const token of tokens) {
            const metaRes = await fetch(
              `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
                spreadsheetId
              )}?fields=spreadsheetId,properties.title,sheets(properties(sheetId,title,index,gridProperties))`,
              {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(15_000),
              }
            ).catch(() => null);
            if (metaRes?.ok) {
              const data = await metaRes.json();
              return NextResponse.json({
                jsonrpc: '2.0',
                id: rpcId,
                result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
              });
            }
          }
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: 'Unable to read spreadsheet metadata' }],
              isError: true,
            },
          });
        }

        case 'sheets_get_values': {
          const spreadsheetId = String(args.spreadsheetId ?? '');
          const range = String(args.range ?? 'A1:Z50');
          const tokens = await getCandidateDriveWriteTokens(userEmail, {
            currentUserOnly: true,
          });
          for (const token of tokens) {
            const valRes = await fetch(
              `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
                spreadsheetId
              )}/values/${encodeURIComponent(range)}`,
              {
                headers: { Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(15_000),
              }
            ).catch(() => null);
            if (valRes?.ok) {
              const data = await valRes.json();
              return NextResponse.json({
                jsonrpc: '2.0',
                id: rpcId,
                result: { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] },
              });
            }
          }
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: 'Unable to read spreadsheet range values' }],
              isError: true,
            },
          });
        }

        case 'sheets_write_rows': {
          const spreadsheetId = String(args.spreadsheetId ?? '');
          const mode =
            args.mode === 'replace_rows' ||
            args.mode === 'update_selected_row' ||
            args.mode === 'add_sheet'
              ? args.mode
              : 'append_rows';
          const rows = Array.isArray(args.rows)
            ? args.rows.map((r) => (Array.isArray(r) ? r.map(String) : [String(r)]))
            : [];
          const res = await sheetsMcpWriteRows({
            driveFileId: spreadsheetId,
            userEmail,
            targetSheetHint: typeof args.sheetName === 'string' ? args.sheetName : undefined,
            mode,
            rows,
            rowIndex: typeof args.rowIndex === 'number' ? args.rowIndex : undefined,
            newSheetName: typeof args.newSheetName === 'string' ? args.newSheetName : undefined,
            columns: Array.isArray(args.columns) ? args.columns.map(String) : undefined,
          });
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              content: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
              isError: !res.updated,
            },
          });
        }

        default:
          return NextResponse.json({
            jsonrpc: '2.0',
            id: rpcId,
            error: { code: -32601, message: `Unknown MCP tool: ${toolName}` },
          });
      }
    } catch (err) {
      return NextResponse.json({
        jsonrpc: '2.0',
        id: rpcId,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : 'Internal MCP execution error',
        },
      });
    }
  }

  return NextResponse.json({
    jsonrpc: '2.0',
    id: rpcId,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}
