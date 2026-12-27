"use client";

import { useEffect, useState } from "react";
import { Button } from "./ui/Button";
import styles from "./ScrollToTop.module.css";

/** Goes back to the top of a long page. */
export default function ScrollToTop() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const update = () => setVisible(window.scrollY > 350);
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  if (!visible) return null;
  return <Button className={styles.top} onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}>↑ Top</Button>;
}
