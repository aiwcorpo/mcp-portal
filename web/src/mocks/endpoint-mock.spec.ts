import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogTool } from '../app/api/generated';
import { mcpEndpointAnswer } from './endpoint-mock';

const DIRECTORY = join(
  process.cwd(),
  'node_modules/@aiwcorpo/mcp-contracts/test-vectors/mcp-endpoint',
);

/** What GET /api/v1/me/mcp-endpoint answers (C12): the wizard's URL, filter, tool count and client commands. */
interface EndpointVector {
  description: string;
  input: {
    publicBaseUrl: string;
    httpQuery?: string;
    rawQuery: string;
    catalog: { name: string; risk: string; access: string; disabled: boolean }[];
  };
  expected: { status: number; body: unknown };
}

/** A vector of the gateway's MCP server (resources, prompts, links, capabilities), tagged with a `kind`. */
interface GatewayVector {
  description: string;
  kind: string;
  input: Record<string, unknown>;
}

type Vector = EndpointVector | GatewayVector;

/**
 * The directory is shared: since 8.0.0 it also holds the vectors of the MCP server behind /mcp (resources/read,
 * prompts/get, resource links, capabilities per protocol era, rate limiting). They describe how the gateway
 * answers a JSON-RPC call; the portal mock answers none, it only mocks the wizard's endpoint answer. Their
 * counterpart is in the gateway tests, and the BFF's McpEndpointVectorsTest skips them the same way. Every
 * vector of the wizard's answer has `publicBaseUrl` and no `kind`; a vector outside that shape has to carry one
 * of the kinds below, so a new shape fails here instead of being skipped silently.
 */
const GATEWAY_KINDS = [
  'read',
  'links',
  'capabilities',
  'method',
  'result-fields',
  'prompt-get',
  'rate-limited',
];

function isEndpointVector(vector: Vector): vector is EndpointVector {
  return 'publicBaseUrl' in vector.input;
}

const all = readdirSync(DIRECTORY)
  .filter((file) => file.endsWith('.json'))
  .map((file): [string, Vector] => [
    file,
    JSON.parse(readFileSync(join(DIRECTORY, file), 'utf8')) as Vector,
  ]);

const vectors = all.filter((entry): entry is [string, EndpointVector] =>
  isEndpointVector(entry[1]),
);
const gatewayVectors = all.filter(([, vector]) => !isEndpointVector(vector));

describe('mock of getMcpEndpoint against the contract vectors (5.1.0)', () => {
  it('runs every vector of the directory', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(15);
  });

  it('leaves out only the vectors of the gateway MCP server', () => {
    expect(all.length).toBe(vectors.length + gatewayVectors.length);
    expect(gatewayVectors.length).toBeGreaterThan(0);
    for (const [file, vector] of gatewayVectors) {
      expect(GATEWAY_KINDS, file).toContain((vector as GatewayVector).kind);
    }
    for (const [file, vector] of vectors) {
      expect('kind' in vector, file).toBe(false);
    }
  });

  it.each(vectors)('%s', (_file, vector) => {
    // A vector with httpQuery goes through the HTTP layer; rawQuery is already what the BFF got after decoding.
    const params =
      vector.input.httpQuery !== undefined
        ? new URLSearchParams(vector.input.httpQuery)
        : new URLSearchParams(
            vector.input.rawQuery
              ? vector.input.rawQuery.split('&').map((part) => {
                  const equals = part.indexOf('=');
                  return [part.slice(0, equals), part.slice(equals + 1)];
                })
              : [],
          );
    const answer = mcpEndpointAnswer(params, vector.input.catalog as unknown as CatalogTool[]);
    expect(answer.status).toBe(vector.expected.status);
    expect(answer.body).toEqual(vector.expected.body);
  });
});
