import type { Server } from "node:http";

export interface DemoSiteServerOptions {
  readonly distDir?: string;
  readonly basePath?: string;
}

export function normalizeBasePath(rawBasePath?: string): string;
export function parsePort(rawPort?: string): number;
export function ensureDemoSiteBuilt(distDir?: string): Promise<void>;
export function createDemoSiteServer(options?: DemoSiteServerOptions): Server;
