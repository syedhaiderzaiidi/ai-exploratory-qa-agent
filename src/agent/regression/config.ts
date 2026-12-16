import { z } from 'zod';

/** A request the operator permits although it is not a plain read. `url` may use * as a wildcard. */
const RequestRuleSchema = z.strictObject({
  method: z.enum(['POST', 'PUT', 'PATCH', 'DELETE']),
  url: z.string().min(1),
  /** POST endpoints shared by reads and writes: allow GraphQL queries, refuse mutations. */
  graphqlQueriesOnly: z.boolean().default(false),
});

export const RegressionConfigSchema = z.strictObject({
  targetUrl: z.url({ protocol: /^https?$/ }),
  /** Other origins the application needs for its data and assets (API, CDN). */
  resourceOrigins: z.array(z.url()).default([]),
  /** When true (default) no write is ever allowed, whatever the allowlists say. */
  readOnly: z.boolean().default(true),
  /** Reads that use a non-GET method (search endpoints, GraphQL queries, token refresh). */
  allowRequests: z.array(RequestRuleSchema).default([]),
  /** Writes permitted during one named test case only. Ignored while readOnly is true. */
  allowWrites: z.array(RequestRuleSchema.extend({ case: z.string().min(1) })).default([]),
  /** Write-like buttons (Add, Save, Submit...) permitted during one named case. Ignored while readOnly is true. */
  allowActions: z.array(z.strictObject({ case: z.string().min(1), name: z.string().min(1) })).default([]),
  /** Telemetry and the like: blocked without counting against a test case. */
  ignoreRequests: z.array(z.string()).default([]),
  /** What is hidden from the model. Local checks and local reports still see the real page. */
  privacy: z
    .strictObject({
      maskEmails: z.boolean().default(true),
      maskPhones: z.boolean().default(true),
      maskAmounts: z.boolean().default(true),
      terms: z.array(z.string()).default([]),
      patterns: z.array(z.string()).default([]),
      /** Table columns whose values are hidden, by header text. */
      columns: z.array(z.string()).default([]),
      /** CSS selectors whose text is hidden. */
      selectors: z.array(z.string()).default([]),
    })
    .prefault({}),
  /** CSS selector for one record, when the application does not use a table. */
  rowSelector: z.string().optional(),
  /** CSS selector for one dropdown choice, when choices are not marked as options. */
  optionSelector: z.string().optional(),
  /** Reload the starting page before each case so one case cannot leak into the next. */
  resetBetweenCases: z.boolean().default(true),
  loginUrlPattern: z.string().default('/(log-?in|sign-?in|auth)(/|$|\\?)'),
  maxStepsPerCase: z.number().int().min(3).max(100).default(25),
  /** Spending limit for this execution. The lifetime ledger limit applies on top of it. */
  budgetUsd: z.number().min(0).max(100).default(0),
  maxCostPerCaseUsd: z.number().positive().default(1),
  maxMinutes: z.number().positive().default(120),
  model: z.string().max(80).optional(),
});
export type RegressionConfig = z.output<typeof RegressionConfigSchema>;
export type RequestRule = z.output<typeof RequestRuleSchema>;
