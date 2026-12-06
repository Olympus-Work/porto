import { SetMetadata } from '@nestjs/common';

export const ALLOW_API_TOKEN_KEY = 'allowApiToken';

/**
 * Lets a route accept a read-only API token as well as a session JWT.
 *
 * API tokens are denied everywhere by default; only mark handlers that never
 * change data (or the MCP endpoint, whose tools are all read-only).
 */
export const AllowApiToken = () => SetMetadata(ALLOW_API_TOKEN_KEY, true);
