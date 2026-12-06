import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Logger,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AllowApiToken } from '../api-tokens/allow-api-token.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { UserPayload } from '../auth/current-user.decorator';
import { McpToolsService } from './mcp-tools.service';
import { buildMcpServer } from './mcp.server';
import { errorMessage } from '../common/error-message';

/**
 * The app version lives in the repo-root package.json (shown in the header as
 * v{version}). src/mcp and dist/mcp sit at the same depth, so the path works
 * in dev, tests and the built server.
 */
function readAppVersion(): string {
  try {
    const raw = readFileSync(
      join(__dirname, '..', '..', '..', 'package.json'),
      'utf8',
    );
    const { version } = JSON.parse(raw) as { version?: unknown };
    return typeof version === 'string' ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const METHOD_NOT_ALLOWED = {
  jsonrpc: '2.0',
  error: { code: -32000, message: 'Method not allowed (stateless server)' },
  id: null,
};

/**
 * Remote MCP endpoint (Streamable HTTP, stateless, JSON responses).
 *
 * Auth is the global guard: a read-only API token (`Bearer porto_…`) or a
 * session JWT. Every tool only reads. GET/DELETE answer 405 so clients know
 * there is no standalone SSE stream or session to end; they are opted in to
 * API tokens only so clients see the 405 instead of a 403.
 */
@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);
  private readonly version = readAppVersion();

  constructor(private readonly tools: McpToolsService) {}

  @Post()
  @AllowApiToken()
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  async handle(
    @CurrentUser() user: UserPayload,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const server = buildMcpServer(this.tools, user.userId, this.version);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      this.logger.error(`MCP request failed: ${errorMessage(e)}`);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error' },
          id: null,
        });
      }
    }
  }

  @Get()
  @AllowApiToken()
  @HttpCode(405)
  getNotAllowed() {
    return METHOD_NOT_ALLOWED;
  }

  @Delete()
  @AllowApiToken()
  @HttpCode(405)
  deleteNotAllowed() {
    return METHOD_NOT_ALLOWED;
  }
}
