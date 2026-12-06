// MCP resources (VSF-027): a stored run's report and one variant's trace, as the same JSON as get_run
// and get_trace (one code path; the trace is read only inside its run folder, as get_trace does). Ids
// are URI-encoded path segments and passed back exactly as decoded, never rebuilt.
import type { AgentTools } from '../agent/runTools.ts';
import { AgentError } from '../agent/types.ts';
import { InvalidParams, ResourceNotFound, type ResourceProvider } from './protocol.ts';

const SCHEME = 'e2e-run://';
const JSON_TYPE = 'application/json';
const PAGE = 50;
const enc = encodeURIComponent;

export const reportUri = (projectId: string, runId: string): string => `${SCHEME}${enc(projectId)}/${enc(runId)}/report`;
export const traceUri = (projectId: string, runId: string, variantId: string): string => `${SCHEME}${enc(projectId)}/${enc(runId)}/trace/${enc(variantId)}`;

const REPORT = /^e2e-run:\/\/([^/]+)\/([^/]+)\/report$/;
const TRACE = /^e2e-run:\/\/([^/]+)\/([^/]+)\/trace\/([^/]+)$/;

function decode(part: string, uri: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new ResourceNotFound(`not an e2e-run resource: ${uri}`);
  }
}

export function resourceProvider(tools: AgentTools): ResourceProvider {
  return {
    templates: [
      { uriTemplate: `${SCHEME}{projectId}/{runId}/report`, name: 'run-report', title: 'e2e run report', description: 'A stored run: summary, failures and the first page of results (same as get_run; page with the tool)', mimeType: JSON_TYPE },
      { uriTemplate: `${SCHEME}{projectId}/{runId}/trace/{variantId}`, name: 'variant-trace', title: 'e2e trace of one variant', description: "One variant's trace.md as data, up to 500 steps (same as get_trace)", mimeType: JSON_TYPE },
    ],
    async list(cursor) {
      const start = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isInteger(start) || start < 0) throw new InvalidParams(`invalid cursor: ${cursor}`);
      // Each project's newest stored run; a run still going is not a resource yet.
      const latest: { uri: string; name: string; title: string; mimeType: string }[] = [];
      for (const r of await tools.latestStoredRuns()) {
        try {
          latest.push({ uri: reportUri(r.projectId, r.runId), name: `${r.label} ${r.runId}`, title: `Latest e2e run of ${r.label}`, mimeType: JSON_TYPE });
        } catch {
          // An id that cannot be URI-encoded (lone surrogate) is left out rather than failing the list.
        }
      }
      return { resources: latest.slice(start, start + PAGE), ...(start + PAGE < latest.length ? { nextCursor: String(start + PAGE) } : {}) };
    },
    async read(uri) {
      try {
        const r = REPORT.exec(uri);
        if (r) return { uri, mimeType: JSON_TYPE, text: JSON.stringify(await tools.getRun({ projectId: decode(r[1]!, uri), runId: decode(r[2]!, uri) })) };
        const t = TRACE.exec(uri);
        if (t) {
          const projectId = decode(t[1]!, uri);
          const runId = decode(t[2]!, uri);
          // The run must belong to the project the URI names (get_trace itself looks in every project).
          await tools.getRun({ projectId, runId, limit: 1 });
          const trace = await tools.getTrace({ runId, variantId: decode(t[3]!, uri), maxSteps: 500 });
          return { uri, mimeType: JSON_TYPE, text: JSON.stringify(trace) };
        }
      } catch (e) {
        if (e instanceof AgentError) throw new ResourceNotFound(`${e.code}: ${e.message}`);
        throw e;
      }
      throw new ResourceNotFound(`not an e2e-run resource: ${uri}`);
    },
  };
}
