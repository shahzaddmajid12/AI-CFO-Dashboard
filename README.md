# CFO Financial Intelligence — Gemini + Supabase Tool-Calling

AI query layer that connects Google Gemini to a Supabase database via function calling, enabling natural-language financial questions to be answered with real operational data.

## Quick Start

```bash
npm install
cp .env.example .env  # Add your Supabase + Gemini credentials
npm run dev            # Interactive CLI
```

Or single-shot:

```bash
echo "What is our net profit margin?" | npm run dev
```

## Architecture

```
src/
├── db.ts       → Supabase client (service role, no RLS)
├── tools.ts    → 5 composable tool definitions + implementations
├── gemini.ts   → LLM orchestration loop with multi-step tool calling
└── chat.ts     → CLI entry point (interactive REPL or piped input)
```

### Design Decisions

**1. Tool Design — Composable, CFO-oriented functions**

Rather than building generic CRUD operations, each tool maps to a real financial analysis need:

| Tool | Purpose | CFO Question It Answers |
|------|---------|------------------------|
| `get_project_margins` | Revenue, expenses, profit, margin % per project | "What's our margin on Home Depot?" |
| `get_expense_breakdown` | Expenses by category with date range support | "Where is the money going?" |
| `get_revenue_trend` | Monthly revenue/expense/profit time series | "How are costs trending?" |
| `audit_technician_expenses` | Anomaly detection (duplicates, outliers, velocity) | "Any suspicious expense patterns?" |
| `get_technician_cost_summary` | Per-technician cost allocation | "Who's our most expensive tech?" |

All tools accept optional filters (org, project, date range) so Gemini can compose precise queries from natural language. This keeps the tool count small (5) while covering the full range of CFO questions.

**2. Anomaly Detection Logic**

The audit tool applies three detection algorithms:
- **Duplicate flights**: Same technician, same amount (±$1), within 3 days
- **Large equipment**: Purchases >2 standard deviations above mean
- **High velocity**: >5 expense charges in any 7-day window per technician

Each finding is returned with severity (HIGH/MEDIUM) and a human-readable explanation so the LLM can synthesize actionable recommendations.

**3. Orchestration Loop**

The Gemini integration uses a multi-round agentic loop:
1. User question → Gemini
2. Gemini picks tool(s) to call → we execute them against Supabase
3. Results fed back → Gemini synthesizes a final answer
4. Loop supports up to 5 rounds for multi-step reasoning

Tool calls within a single round execute in parallel via `Promise.all`.

**4. No ORM, No Stored Procedures**

All queries use the Supabase PostgREST query builder with `!inner` joins. This keeps the data layer in TypeScript (co-located with tool definitions), avoids migration dependencies, and makes the query logic fully visible in code review.

**5. Strict TypeScript**

- `strict: true` in tsconfig
- All Gemini tool schemas use proper `SchemaType` enums
- Supabase results are explicitly typed at the point of use

## Test Output

# Test Question Output

## Question 1: Profitability

**Prompt:** "What is our overall net profit margin across all Home Depot locations?"

**Tool calls:** `get_project_margins({"org_name":"Home Depot"})`

**Answer:**

Here are the project margins for Home Depot:

**Home Depot Atlanta Project**
*   **Total Revenue:** $313,912
*   **Total Expenses:** $61,612
*   **Gross Profit:** $252,300
*   **Net Margin:** 80.37%
*   **Budget Utilization:** 41.07%

**Home Depot Phoenix Project**
*   **Total Revenue:** $277,875
*   **Total Expenses:** $55,097
*   **Gross Profit:** $222,778
*   **Net Margin:** 80.17%
*   **Budget Utilization:** 50.09%

**Key Insights & Concerns:**

Both Home Depot projects demonstrate **exceptionally strong net margins above 80%**, indicating highly profitable operations. The **budget utilization rates of 41.07% and 50.09% are relatively low**. This could suggest conservative budgeting, efficient project execution well under budget, or potentially an overestimation of project costs during the planning phase. Further investigation into the budget vs. actuals for specific expense categories might be warranted to understand this better.

---

## Question 2: Fraud Detection

**Prompt:** "Run an audit on technician expenses over the last year. Are there any duplicate flight billings or unusually large equipment purchases we should investigate?"

**Tool calls:** `audit_technician_expenses({"months":12})`

**Answer:**

 **Technician Expense Audit: Last 12 Months**

The audit for the last 12 months revealed **7 findings**, comprising **3 HIGH severity** issues and **4 MEDIUM severity** issues.

**Key Concerns (HIGH Severity):**

*   **Duplicate Flight Billings:**
    *   **Sarah Miller (7-Eleven Global, 7-Eleven Dallas South):** A $360.00 flight was billed on 2025-06-01 and again on 2025-06-03. This warrants immediate investigation for potential erroneous or fraudulent duplicate submissions.
    *   **Aisha Patel (Home Depot Field Ops, Home Depot Phoenix):** A $580.00 flight was billed twice on the same day, 2026-01-19. This is a clear duplication and requires urgent review.
*   **Unusually Large Equipment Purchase:**
    *   **Marcus Thorne (7-Eleven Global, 7-Eleven Chicago Loop):** An equipment purchase of $7,500.00 on 2026-02-12 is significantly above the mean (10.5 standard deviations). This large expenditure needs to be validated for business necessity and proper authorization.

**Areas for Further Review (MEDIUM Severity - High Expense Velocity):**

*   **David Chen (Home Depot Field Ops, Home Depot Atlanta):** Incurred 6 expenses totaling $1,463.00 within a 7-day period starting 2025-05-12.
*   **Marcus Thorne (7-Eleven Global, 7-Eleven Chicago Loop):** Incurred 7 expenses totaling $1,245.00 within a 7-day period starting 2025-05-27.
*   **Sarah Miller (7-Eleven Global, 7-Eleven Dallas South):** Incurred 7 expenses totaling $1,704.00 within a 7-day period starting 2025-05-13.
*   **Aisha Patel (Home Depot Field Ops, Home Depot Phoenix):** Incurred 6 expenses totaling $1,827.00 within a 7-day period starting 2025-06-02.

**CFO Insights:**

The presence of multiple high-severity duplicate flight billings indicates a potential control weakness in expense submission or approval processes that needs immediate attention. The exceptionally large equipment purchase by Marcus Thorne also requires thorough justification. The high expense velocity findings, while not necessarily fraudulent, suggest technicians may be incurring numerous smaller costs in quick succession, which could impact overall project profitability and warrant a deeper dive into expense categories for these individuals and projects.

**Recommendation:**

*   Initiate a detailed investigation into the duplicate flight claims for Sarah Miller and Aisha Patel.
*   Require a comprehensive justification and approval trail for Marcus Thorne's $7,500.00 equipment purchase.
*   Review expense patterns for technicians flagged with high expense velocity to understand underlying causes and identify potential areas for cost optimization or policy reinforcement.

## Environment Variables

```env
SUPABASE_URL=https://...supabase.co
SUPABASE_SERVICE_KEY=eyJ...
GEMINI_API_KEY=AIza...
```

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Run interactive CLI via ts-node |
| `npm run build` | Compile TypeScript to dist/ |
| `npm run start` | Run compiled JS |
| `npm run typecheck` | Type-check without emitting |
