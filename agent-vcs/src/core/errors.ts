/**
 * Error type and exit codes for avc (see docs/AGENT-VCS.md, Interfaces).
 * Exit codes: 0 success, 1 usage error, 2 not found, 3 conflict/CAS,
 * 4 test failure, 5 internal error. Errors print as one line on stderr:
 * `avc: <code>: <message>`.
 */

export type AvcExitCode = 1 | 2 | 3 | 4 | 5;

export class AvcError extends Error {
  readonly code: string;
  readonly exitCode: AvcExitCode;

  constructor(code: string, exitCode: AvcExitCode, message: string) {
    super(message);
    this.name = "AvcError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function usageError(message: string): AvcError {
  return new AvcError("usage", 1, message);
}

export function notFoundError(message: string, code = "not_found"): AvcError {
  return new AvcError(code, 2, message);
}

export function conflictError(message: string, code = "conflict"): AvcError {
  return new AvcError(code, 3, message);
}

export function testFailureError(message: string): AvcError {
  return new AvcError("test_failed", 4, message);
}

export function internalError(message: string): AvcError {
  return new AvcError("internal", 5, message);
}

/** The one-line stderr form every avc error uses. */
export function formatAvcError(err: AvcError): string {
  return `avc: ${err.code}: ${err.message}`;
}
