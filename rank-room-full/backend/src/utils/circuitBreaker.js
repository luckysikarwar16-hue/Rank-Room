/* Circuit breaker for external dependencies (webhooks, cache backends, backups).
 * States: CLOSED -> OPEN (after failureThreshold failures) -> HALF_OPEN (after resetTimeoutMs)
 * -> CLOSED (after successThreshold successful probes) or back to OPEN on any failure.
 * No external dependencies; deterministic clock injection makes it unit-testable. */

const STATE = Object.freeze({ CLOSED: "CLOSED", OPEN: "OPEN", HALF_OPEN: "HALF_OPEN" });

class CircuitOpenError extends Error {
  constructor(name, retryAfterMs) {
    super(`${name} circuit is open; retry after ${retryAfterMs}ms`);
    this.name = "CircuitOpenError";
    this.code = "CIRCUIT_OPEN";
    this.status = 503;
    this.retryAfterMs = retryAfterMs;
  }
}

class CircuitBreaker {
  constructor(options = {}) {
    this.name = options.name || "dependency";
    this.failureThreshold = Math.max(1, Number(options.failureThreshold) || 3);
    this.successThreshold = Math.max(1, Number(options.successThreshold) || 1);
    this.resetTimeoutMs = Math.max(0, Number(options.resetTimeoutMs) || 10000);
    this.now = typeof options.now === "function" ? options.now : () => Date.now();
    this.state = STATE.CLOSED;
    this.failures = 0;
    this.successes = 0;
    this.openedAt = 0;
    this.lastFailure = null;
    this.totalCalls = 0;
    this.rejectedCalls = 0;
  }

  getState() {
    const retryAfterMs = this.state === STATE.OPEN
      ? Math.max(0, this.openedAt + this.resetTimeoutMs - this.now())
      : 0;
    return {
      name: this.name,
      state: this.state,
      failures: this.failures,
      successes: this.successes,
      totalCalls: this.totalCalls,
      rejectedCalls: this.rejectedCalls,
      retryAfterMs,
      lastFailure: this.lastFailure
    };
  }

  _beforeCall() {
    const now = this.now();
    if (this.state === STATE.OPEN) {
      if (now - this.openedAt < this.resetTimeoutMs) {
        this.rejectedCalls += 1;
        throw new CircuitOpenError(this.name, this.openedAt + this.resetTimeoutMs - now);
      }
      this.state = STATE.HALF_OPEN;
      this.successes = 0;
    }
    this.totalCalls += 1;
    return now;
  }

  _onSuccess() {
    this.failures = 0;
    this.lastFailure = null;
    if (this.state === STATE.HALF_OPEN) {
      this.successes += 1;
      if (this.successes >= this.successThreshold) {
        this.state = STATE.CLOSED;
        this.successes = 0;
      }
    }
  }

  _onFailure(err) {
    this.lastFailure = err && err.message ? err.message : String(err);
    if (this.state === STATE.HALF_OPEN) {
      this.state = STATE.OPEN;
      this.openedAt = this.now();
      this.successes = 0;
      this.failures = this.failureThreshold;
      return;
    }
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.state = STATE.OPEN;
      this.openedAt = this.now();
    }
  }

  async execute(fn) {
    this._beforeCall();
    try {
      const result = await fn();
      this._onSuccess();
      return result;
    } catch (err) {
      this._onFailure(err);
      throw err;
    }
  }

  reset() {
    this.state = STATE.CLOSED;
    this.failures = 0;
    this.successes = 0;
    this.openedAt = 0;
    this.lastFailure = null;
  }
}

module.exports = { CircuitBreaker, CircuitOpenError, STATE };
