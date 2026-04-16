/**
 * Tool definitions and implementations for the CFO dashboard AI query layer.
 *
 * Each tool maps 1-to-1 to a Gemini FunctionDeclaration and has a typed
 * implementation that queries Supabase directly.
 */

import { supabase } from "./db";
import { SchemaType, type FunctionDeclaration } from "@google/generative-ai";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ProjectMarginRow {
  project_id: string;
  project_name: string;
  org_name: string;
  budget: number;
  total_revenue: number;
  total_expenses: number;
  gross_profit: number;
  margin_pct: number;
  budget_utilization_pct: number;
}

interface ExpenseBreakdownRow {
  org_name: string;
  project_name: string;
  category: string;
  total_amount: number;
  transaction_count: number;
  avg_per_transaction: number;
}

interface TrendRow {
  month: string;
  org_name: string;
  total_revenue: number;
  total_expenses: number;
  net_profit: number;
  margin_pct: number;
}

interface AuditFinding {
  type: "duplicate_flight" | "large_equipment" | "high_expense_velocity";
  severity: "HIGH" | "MEDIUM";
  technician: string;
  project_name: string;
  org_name: string;
  amount: number;
  date: string;
  detail: string;
}

interface TechnicianCostRow {
  technician: string;
  email: string;
  org_name: string;
  total_expenses: number;
  by_category: Record<string, number>;
  project_count: number;
}

// ---------------------------------------------------------------------------
// Tool 1: get_project_margins
// Revenue, expenses, gross profit, and margin % per project.
// ---------------------------------------------------------------------------

async function getProjectMargins(args: {
  org_name?: string;
  status?: string;
}): Promise<ProjectMarginRow[]> {
  const query = supabase
    .from("projects")
    .select(
      `id, name, budget, status,
       organizations!inner(name),
       revenue(amount),
       expenses(amount)`
    )
    .order("name");

  if (args.status) query.eq("status", args.status);

  const { data: rows, error } = await query;
  if (error) throw new Error(`get_project_margins: ${error.message}`);

  return (rows ?? [])
    .map((p: any) => {
      const totalRevenue: number = (p.revenue ?? []).reduce(
        (s: number, r: any) => s + Number(r.amount),
        0
      );
      const totalExpenses: number = (p.expenses ?? []).reduce(
        (s: number, e: any) => s + Number(e.amount),
        0
      );
      const grossProfit = totalRevenue - totalExpenses;

      return {
        project_id: p.id,
        project_name: p.name,
        org_name: p.organizations.name,
        budget: Number(p.budget),
        total_revenue: totalRevenue,
        total_expenses: totalExpenses,
        gross_profit: grossProfit,
        margin_pct:
          totalRevenue > 0
            ? Math.round((grossProfit / totalRevenue) * 10000) / 100
            : 0,
        budget_utilization_pct:
          Number(p.budget) > 0
            ? Math.round((totalExpenses / Number(p.budget)) * 10000) / 100
            : 0,
      };
    })
    .filter((r) =>
      args.org_name
        ? r.org_name.toLowerCase().includes(args.org_name.toLowerCase())
        : true
    );
}

// ---------------------------------------------------------------------------
// Tool 2: get_expense_breakdown
// Expenses grouped by category for a project or org, optional date range.
// ---------------------------------------------------------------------------

async function getExpenseBreakdown(args: {
  org_name?: string;
  project_name?: string;
  from_date?: string;
  to_date?: string;
}): Promise<ExpenseBreakdownRow[]> {
  let query = supabase
    .from("expenses")
    .select(
      `category, amount, date,
       projects!inner(name, organizations!inner(name))`
    );

  if (args.from_date) query = query.gte("date", args.from_date);
  if (args.to_date) query = query.lte("date", args.to_date);

  const { data, error } = await query;
  if (error) throw new Error(`get_expense_breakdown: ${error.message}`);

  const filtered = (data ?? []).filter((e: any) => {
    const orgMatch = args.org_name
      ? (e.projects.organizations.name as string)
          .toLowerCase()
          .includes(args.org_name!.toLowerCase())
      : true;
    const projMatch = args.project_name
      ? (e.projects.name as string)
          .toLowerCase()
          .includes(args.project_name!.toLowerCase())
      : true;
    return orgMatch && projMatch;
  });

  const map = new Map<string, ExpenseBreakdownRow>();
  for (const e of filtered) {
    const rec = e as any;
    const key = `${rec.projects.organizations.name}||${rec.projects.name}||${rec.category}`;
    const existing = map.get(key);
    if (existing) {
      existing.total_amount += Number(rec.amount);
      existing.transaction_count += 1;
    } else {
      map.set(key, {
        org_name: rec.projects.organizations.name,
        project_name: rec.projects.name,
        category: rec.category,
        total_amount: Number(rec.amount),
        transaction_count: 1,
        avg_per_transaction: 0,
      });
    }
  }

  return Array.from(map.values()).map((r) => ({
    ...r,
    total_amount: Math.round(r.total_amount * 100) / 100,
    avg_per_transaction:
      Math.round((r.total_amount / r.transaction_count) * 100) / 100,
  }));
}

// ---------------------------------------------------------------------------
// Tool 3: get_revenue_trend
// Monthly revenue and expense totals for trend analysis.
// ---------------------------------------------------------------------------

async function getRevenueTrend(args: {
  org_name?: string;
  months?: number;
}): Promise<TrendRow[]> {
  const monthsBack = args.months ?? 24;
  const since = new Date(
    Date.now() - monthsBack * 30 * 86400000
  ).toISOString();

  const [{ data: revData, error: revErr }, { data: expData, error: expErr }] =
    await Promise.all([
      supabase
        .from("revenue")
        .select(
          "amount, date, projects!inner(name, organizations!inner(name))"
        )
        .gte("date", since),
      supabase
        .from("expenses")
        .select(
          "amount, date, projects!inner(name, organizations!inner(name))"
        )
        .gte("date", since),
    ]);

  if (revErr) throw new Error(`get_revenue_trend (rev): ${revErr.message}`);
  if (expErr) throw new Error(`get_revenue_trend (exp): ${expErr.message}`);

  const agg = new Map<string, { rev: number; exp: number }>();

  const orgFilter = (orgName: string) =>
    args.org_name
      ? orgName.toLowerCase().includes(args.org_name.toLowerCase())
      : true;

  for (const r of (revData ?? []) as any[]) {
    const orgName: string = r.projects.organizations.name;
    if (!orgFilter(orgName)) continue;
    const month: string = r.date.slice(0, 7);
    const key = `${orgName}||${month}`;
    const cur = agg.get(key) ?? { rev: 0, exp: 0 };
    cur.rev += Number(r.amount);
    agg.set(key, cur);
  }

  for (const e of (expData ?? []) as any[]) {
    const orgName: string = e.projects.organizations.name;
    if (!orgFilter(orgName)) continue;
    const month: string = e.date.slice(0, 7);
    const key = `${orgName}||${month}`;
    const cur = agg.get(key) ?? { rev: 0, exp: 0 };
    cur.exp += Number(e.amount);
    agg.set(key, cur);
  }

  return Array.from(agg.entries())
    .map(([key, val]) => {
      const [org_name, month] = key.split("||");
      const net = val.rev - val.exp;
      return {
        month,
        org_name,
        total_revenue: Math.round(val.rev * 100) / 100,
        total_expenses: Math.round(val.exp * 100) / 100,
        net_profit: Math.round(net * 100) / 100,
        margin_pct:
          val.rev > 0 ? Math.round((net / val.rev) * 10000) / 100 : 0,
      };
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

// ---------------------------------------------------------------------------
// Tool 4: audit_technician_expenses
// Anomaly detection: duplicate flights, large equipment, high velocity.
// ---------------------------------------------------------------------------

interface ExpenseRow {
  id: string;
  amount: number;
  category: string;
  date: string;
  tech_name: string;
  tech_email: string;
  project_name: string;
  org_name: string;
}

function toExpenseRows(data: any[]): ExpenseRow[] {
  return data.map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    category: r.category,
    date: r.date,
    tech_name: r.users.full_name,
    tech_email: r.users.email,
    project_name: r.projects.name,
    org_name: r.projects.organizations.name,
  }));
}

async function auditTechnicianExpenses(args: {
  months?: number;
}): Promise<{ findings: AuditFinding[]; summary: string }> {
  const monthsBack = args.months ?? 12;
  const since = new Date(
    Date.now() - monthsBack * 30 * 86400000
  ).toISOString();

  const { data, error } = await supabase
    .from("expenses")
    .select(
      `id, amount, category, date,
       users!inner(full_name, email),
       projects!inner(name, organizations!inner(name))`
    )
    .gte("date", since)
    .order("date");

  if (error) throw new Error(`audit_technician_expenses: ${error.message}`);

  const rows = toExpenseRows((data ?? []) as any[]);
  const findings: AuditFinding[] = [];

  // --- Duplicate flight detection ---
  const flights = rows.filter((r) => r.category === "Flight");
  for (let i = 0; i < flights.length; i++) {
    for (let j = i + 1; j < flights.length; j++) {
      const a = flights[i];
      const b = flights[j];
      if (a.tech_email !== b.tech_email) continue;
      if (Math.abs(a.amount - b.amount) > 1) continue;
      const daysDiff =
        Math.abs(
          new Date(a.date).getTime() - new Date(b.date).getTime()
        ) / 86400000;
      if (daysDiff <= 3) {
        findings.push({
          type: "duplicate_flight",
          severity: "HIGH",
          technician: a.tech_name,
          project_name: `${a.project_name} / ${b.project_name}`,
          org_name: a.org_name,
          amount: a.amount,
          date: a.date.slice(0, 10),
          detail: `Possible duplicate: $${a.amount.toFixed(2)} flight billed on ${a.date.slice(0, 10)} and ${b.date.slice(0, 10)} (${daysDiff.toFixed(1)} days apart)`,
        });
      }
    }
  }

  // --- Large equipment purchases (> mean + 2 std deviations) ---
  const equipment = rows.filter((r) => r.category === "Equipment");
  if (equipment.length >= 3) {
    const amounts = equipment.map((e) => e.amount);
    const mean = amounts.reduce((s, v) => s + v, 0) / amounts.length;
    const variance =
      amounts.reduce((s, v) => s + Math.pow(v - mean, 2), 0) / amounts.length;
    const stddev = Math.sqrt(variance);
    const threshold = mean + 2 * stddev;

    for (const e of equipment) {
      if (e.amount > threshold) {
        findings.push({
          type: "large_equipment",
          severity: "HIGH",
          technician: e.tech_name,
          project_name: e.project_name,
          org_name: e.org_name,
          amount: e.amount,
          date: e.date.slice(0, 10),
          detail: `Equipment purchase $${e.amount.toFixed(2)} is ${((e.amount - mean) / stddev).toFixed(1)}σ above mean ($${mean.toFixed(2)})`,
        });
      }
    }
  }

  // --- High expense velocity: > 5 expenses in any 7-day window ---
  const byTech = new Map<string, ExpenseRow[]>();
  for (const r of rows) {
    const list = byTech.get(r.tech_email) ?? [];
    list.push(r);
    byTech.set(r.tech_email, list);
  }
  for (const [, techRows] of byTech) {
    const sorted = [...techRows].sort(
      (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime()
    );
    for (let i = 0; i < sorted.length; i++) {
      const windowItems = sorted.filter((r) => {
        const diff =
          (new Date(r.date).getTime() - new Date(sorted[i].date).getTime()) /
          86400000;
        return diff >= 0 && diff <= 7;
      });
      if (windowItems.length > 5) {
        const total = windowItems.reduce((s, r) => s + r.amount, 0);
        findings.push({
          type: "high_expense_velocity",
          severity: "MEDIUM",
          technician: sorted[i].tech_name,
          project_name: sorted[i].project_name,
          org_name: sorted[i].org_name,
          amount: Math.round(total * 100) / 100,
          date: sorted[i].date.slice(0, 10),
          detail: `${windowItems.length} expenses totaling $${total.toFixed(2)} within 7 days starting ${sorted[i].date.slice(0, 10)}`,
        });
        break;
      }
    }
  }

  // De-duplicate
  const unique = findings.filter(
    (f, i, arr) =>
      arr.findIndex(
        (x) =>
          x.type === f.type &&
          x.technician === f.technician &&
          x.date === f.date &&
          x.amount === f.amount
      ) === i
  );

  const highCount = unique.filter((f) => f.severity === "HIGH").length;
  const medCount = unique.filter((f) => f.severity === "MEDIUM").length;

  return {
    findings: unique,
    summary: `Audit complete: ${unique.length} finding(s) — ${highCount} HIGH, ${medCount} MEDIUM. Period: last ${monthsBack} months.`,
  };
}

// ---------------------------------------------------------------------------
// Tool 5: get_technician_cost_summary
// Per-technician total expense and category breakdown.
// ---------------------------------------------------------------------------

async function getTechnicianCostSummary(args: {
  org_name?: string;
  from_date?: string;
  to_date?: string;
}): Promise<TechnicianCostRow[]> {
  let query = supabase
    .from("expenses")
    .select(
      `amount, category, date,
       users!inner(full_name, email, organizations!inner(name)),
       projects!inner(id)`
    );

  if (args.from_date) query = query.gte("date", args.from_date);
  if (args.to_date) query = query.lte("date", args.to_date);

  const { data, error } = await query;
  if (error) throw new Error(`get_technician_cost_summary: ${error.message}`);

  const map = new Map<
    string,
    {
      technician: string;
      email: string;
      org_name: string;
      total: number;
      categories: Map<string, number>;
      projects: Set<string>;
    }
  >();

  for (const raw of (data ?? []) as any[]) {
    const email: string = raw.users.email;
    const orgName: string = raw.users.organizations.name;

    if (
      args.org_name &&
      !orgName.toLowerCase().includes(args.org_name.toLowerCase())
    )
      continue;

    const entry = map.get(email) ?? {
      technician: raw.users.full_name,
      email,
      org_name: orgName,
      total: 0,
      categories: new Map<string, number>(),
      projects: new Set<string>(),
    };
    entry.total += Number(raw.amount);
    entry.categories.set(
      raw.category,
      (entry.categories.get(raw.category) ?? 0) + Number(raw.amount)
    );
    entry.projects.add(raw.projects.id);
    map.set(email, entry);
  }

  return Array.from(map.values()).map((v) => ({
    technician: v.technician,
    email: v.email,
    org_name: v.org_name,
    total_expenses: Math.round(v.total * 100) / 100,
    by_category: Object.fromEntries(
      Array.from(v.categories.entries()).map(([k, val]) => [
        k,
        Math.round(val * 100) / 100,
      ])
    ),
    project_count: v.projects.size,
  }));
}

// ---------------------------------------------------------------------------
// Dispatch: maps Gemini tool call names to implementations
// ---------------------------------------------------------------------------

export async function dispatchTool(
  name: string,
  args: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case "get_project_margins":
      return getProjectMargins(args as Parameters<typeof getProjectMargins>[0]);
    case "get_expense_breakdown":
      return getExpenseBreakdown(
        args as Parameters<typeof getExpenseBreakdown>[0]
      );
    case "get_revenue_trend":
      return getRevenueTrend(args as Parameters<typeof getRevenueTrend>[0]);
    case "audit_technician_expenses":
      return auditTechnicianExpenses(
        args as Parameters<typeof auditTechnicianExpenses>[0]
      );
    case "get_technician_cost_summary":
      return getTechnicianCostSummary(
        args as Parameters<typeof getTechnicianCostSummary>[0]
      );
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

// ---------------------------------------------------------------------------
// Gemini FunctionDeclarations
// ---------------------------------------------------------------------------

export const toolDeclarations: FunctionDeclaration[] = [
  {
    name: "get_project_margins",
    description:
      "Returns revenue, total expenses, gross profit, and net margin percentage for each project. Optionally filter by organization name or project status. Use this to answer profitability questions.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        org_name: {
          type: SchemaType.STRING,
          description:
            "Filter by organization name substring (e.g. 'Home Depot', '7-Eleven'). Omit for all orgs.",
        },
        status: {
          type: SchemaType.STRING,
          description:
            "Filter by project status: 'active', 'completed', or 'on_hold'. Omit for all.",
        },
      },
    },
  },
  {
    name: "get_expense_breakdown",
    description:
      "Returns expenses grouped by category (Flight, Hotel, Meals, Equipment, etc.) for projects or organizations. Supports optional date range. Use this for cost structure analysis.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        org_name: {
          type: SchemaType.STRING,
          description: "Filter by organization name substring.",
        },
        project_name: {
          type: SchemaType.STRING,
          description: "Filter by project name substring.",
        },
        from_date: {
          type: SchemaType.STRING,
          description: "ISO date string (YYYY-MM-DD) start of range.",
        },
        to_date: {
          type: SchemaType.STRING,
          description: "ISO date string (YYYY-MM-DD) end of range.",
        },
      },
    },
  },
  {
    name: "get_revenue_trend",
    description:
      "Returns monthly revenue, expenses, net profit, and margin percentage over time. Use this for trend analysis, YoY comparisons, and expense inflation questions.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        org_name: {
          type: SchemaType.STRING,
          description: "Filter by organization name substring.",
        },
        months: {
          type: SchemaType.NUMBER,
          description: "Number of months to look back (default 24).",
        },
      },
    },
  },
  {
    name: "audit_technician_expenses",
    description:
      "Runs a fraud and anomaly audit on technician expenses. Detects: duplicate flight billings (same tech, same amount, within 3 days), unusually large equipment purchases (>2 standard deviations above mean), and high expense velocity (>5 charges in 7 days). Returns structured findings with severity.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        months: {
          type: SchemaType.NUMBER,
          description: "Audit window in months (default 12).",
        },
      },
    },
  },
  {
    name: "get_technician_cost_summary",
    description:
      "Returns per-technician total expenses broken down by category. Use this to compare technician travel costs, identify high-cost technicians, or analyze cost allocation.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        org_name: {
          type: SchemaType.STRING,
          description: "Filter by organization name substring.",
        },
        from_date: {
          type: SchemaType.STRING,
          description: "ISO date string start of range.",
        },
        to_date: {
          type: SchemaType.STRING,
          description: "ISO date string end of range.",
        },
      },
    },
  },
];
