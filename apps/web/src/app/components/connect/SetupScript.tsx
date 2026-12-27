"use client";

import { useState } from "react";
import { setupSql } from "../../lib/setupSql";
import CodeBlock from "../ui/CodeBlock";
import form from "../ui/form.module.css";

/** The SQL that prepares a database, with a choice for what is optional. */
export default function SetupScript() {
  const [plans, setPlans] = useState(true);
  const [indexTests, setIndexTests] = useState(false);
  return (
    <div className={form.form}>
      <label className={form.check}>
        <input type="checkbox" checked={plans} onChange={(e) => setPlans(e.target.checked)} />
        <span>
          Show query plans
          <small>PostgreSQL only explains a query to a user who may read its tables. PG Vitals asks for the plan, not for the rows.</small>
        </span>
      </label>
      <label className={form.check}>
        <input type="checkbox" checked={indexTests} onChange={(e) => setIndexTests(e.target.checked)} />
        <span>
          Test indexes before creating them
          <small>Needs the extension HypoPG. Not every provider has it.</small>
        </span>
      </label>
      <CodeBlock code={setupSql({ plans, indexTests })} />
    </div>
  );
}
