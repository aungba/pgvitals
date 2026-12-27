"use client";

import { useEffect, useRef, useState } from "react";
import form from "../ui/form.module.css";
import { docCategories, docSections } from "./docsData";
import styles from "./Docs.module.css";
import prose from "./Prose.module.css";

/** Every topic of the docs. The one in the address (#queries) is open. */
export default function Docs() {
  const [open, setOpen] = useState(docSections[0].id);
  const [search, setSearch] = useState("");
  // On a phone only: the list is above the text, so it stays closed
  const [listed, setListed] = useState(false);
  const top = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const read = () => {
      const id = window.location.hash.slice(1);
      if (!docSections.some((s) => s.id === id)) return;
      setOpen(id);
      setListed(false);
      top.current?.scrollIntoView({ block: "start" });
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  const text = search.trim().toLowerCase();
  const found = docSections.filter((s) => [s.title, s.category, s.keywords].some((t) => t.toLowerCase().includes(text)));
  const index = docSections.findIndex((s) => s.id === open);
  const [before, section, after] = [docSections[index - 1], docSections[index], docSections[index + 1]];

  return (
    <div ref={top} className={styles.docs}>
      <aside data-open={listed || undefined}>
        <button type="button" className={styles.toggle} aria-expanded={listed} onClick={() => setListed(!listed)}>
          <span>{section.title}</span>
          {listed ? "Close" : "All topics"}
        </button>
        <div className={styles.list}>
          <input
            type="search" className={form.input} placeholder="Search topics" aria-label="Search topics"
            value={search} onChange={(e) => setSearch(e.target.value)}
          />
          <nav aria-label="Topics">
            {docCategories.map((category) => {
              const sections = found.filter((s) => s.category === category);
              return sections.length > 0 && (
                <div key={category}>
                  <h2>{category}</h2>
                  {sections.map((s) => <a key={s.id} href={`#${s.id}`} aria-current={s.id === open ? "page" : undefined}>{s.title}</a>)}
                </div>
              );
            })}
          </nav>
          {found.length === 0 && <p role="status">No topic matches “{search.trim()}”.</p>}
        </div>
      </aside>
      <div>
        <article key={open} className={prose.prose}>{section.content}</article>
        <nav aria-label="Previous and next topic" className={styles.steps}>
          {before && <a href={`#${before.id}`}><span>Before</span>{before.title}</a>}
          {after && <a href={`#${after.id}`} data-next><span>Next</span>{after.title}</a>}
        </nav>
      </div>
    </div>
  );
}
