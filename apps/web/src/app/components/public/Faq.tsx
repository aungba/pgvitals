"use client";

import { useState } from "react";
import SegmentedControl from "../ui/SegmentedControl";
import form from "../ui/form.module.css";
import { FAQ_TOPICS, QUESTIONS, type Question } from "./faqData";
import styles from "./Faq.module.css";

const TOPICS = [{ key: "all", label: "All" }, ...FAQ_TOPICS] as const;

export function Questions({ questions }: { questions: Question[] }) {
  return (
    <div className={styles.questions}>
      {questions.map(({ q, a }) => (
        <details key={q}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </div>
  );
}

/** Every question, with a search and a choice of topic. */
export default function Faq() {
  const [search, setSearch] = useState("");
  const [topic, setTopic] = useState<(typeof TOPICS)[number]["key"]>("all");
  const text = search.trim().toLowerCase();
  const found = QUESTIONS.filter(({ topic: t, q, a }) => (topic === "all" || t === topic) && `${q} ${a}`.toLowerCase().includes(text));

  return (
    <>
      <div className={styles.find}>
        <input
          type="search" className={form.input} placeholder="Search questions" aria-label="Search questions"
          value={search} onChange={(e) => setSearch(e.target.value)}
        />
        <SegmentedControl label="Topic" options={TOPICS} value={topic} onChange={setTopic} />
      </div>
      {found.length > 0 ? <Questions questions={found} /> : <p role="status" className={styles.none}>No question matches. Try another word, or All topics.</p>}
    </>
  );
}
