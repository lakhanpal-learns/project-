/**
 * In-memory admin/moderation + live-monitoring state.
 *
 * Swap this for Redis or a database when you need persistence across
 * restarts or multiple instances.
 */

export interface BanRecord {
  reason: string;
  at: number;
}

export interface ReportRecord {
  ip: string;
  reason: string;
  at: number;
}

export interface ActiveConnection {
  socketId: string;
  ip: string;
  connectedAt: number;
  country?: string;
  city?: string;
}

class AdminStore {
  private banned = new Map<string, BanRecord>();
  private reports: ReportRecord[] = [];
  private active = new Map<string, ActiveConnection>();
  private uniqueIps = new Set<string>();

  private counters = {
    connections: 0,
    blockedMessages: 0,
    reports: 0,
    bans: 0,
  };

  /** Register a live socket and remember its IP. */
  registerConnection(socketId: string, ip: string): void {
    this.counters.connections += 1;
    this.uniqueIps.add(ip);
    this.active.set(socketId, {
      socketId,
      ip,
      connectedAt: Date.now(),
    });
  }

  unregisterConnection(socketId: string): void {
    this.active.delete(socketId);
  }

  setGeo(socketId: string, country?: string, city?: string): void {
    const connection = this.active.get(socketId);
    if (!connection) return;
    if (country) connection.country = country;
    if (city) connection.city = city;
  }

  /** IP currently associated with a live socket, if it is local. */
  getIp(socketId: string): string | undefined {
    return this.active.get(socketId)?.ip;
  }

  listActive(): ActiveConnection[] {
    return Array.from(this.active.values())
      .map((connection) => ({ ...connection }))
      .sort((a, b) => b.connectedAt - a.connectedAt);
  }

  recordBlockedMessage(ip: string): void {
    this.counters.blockedMessages += 1;
    this.report(ip, 'explicit-text');
  }

  report(ip: string, reason: string): void {
    this.counters.reports += 1;
    this.reports.unshift({ ip, reason, at: Date.now() });
    if (this.reports.length > 500) this.reports.pop();
  }

  ban(ip: string, reason: string): void {
    this.banned.set(ip, { reason, at: Date.now() });
    this.counters.bans += 1;
  }

  unban(ip: string): void {
    this.banned.delete(ip);
  }

  isBanned(ip: string): boolean {
    return this.banned.has(ip);
  }

  listBanned(): Array<{ ip: string } & BanRecord> {
    return Array.from(this.banned.entries()).map(([ip, record]) => ({
      ip,
      ...record,
    }));
  }

  listReports(): ReportRecord[] {
    return this.reports.slice();
  }

  stats(): typeof this.counters & {
    banned: number;
    activeConnections: number;
    uniqueIps: number;
  } {
    return {
      ...this.counters,
      banned: this.banned.size,
      activeConnections: this.active.size,
      uniqueIps: this.uniqueIps.size,
    };
  }
}

export const banStore = new AdminStore();
