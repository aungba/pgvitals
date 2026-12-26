import { describe, it, expect } from "vitest";
import { assertReadOnly } from "../src/lib/safe-query.js";

/* ===================================================================
   Tests: assertReadOnly — the first-keyword check
   Blocking writes is Postgres's job; tests-integration/read-only.test.ts
   covers that against a real database.
   =================================================================== */

describe("assertReadOnly", () => {
  describe("should ALLOW safe statements", () => {
    it("allows SELECT", () => {
      expect(() => assertReadOnly("SELECT 1")).not.toThrow();
    });

    it("allows SHOW", () => {
      expect(() => assertReadOnly("SHOW max_connections")).not.toThrow();
    });

    it("allows WITH (CTEs)", () => {
      expect(() =>
        assertReadOnly("WITH cte AS (SELECT 1) SELECT * FROM cte")
      ).not.toThrow();
    });

    it("allows EXPLAIN", () => {
      expect(() =>
        assertReadOnly("EXPLAIN (FORMAT JSON) SELECT * FROM t")
      ).not.toThrow();
    });

    it("allows case-insensitive SELECT", () => {
      expect(() => assertReadOnly("select * from t")).not.toThrow();
    });

    it("strips block comments before checking", () => {
      expect(() =>
        assertReadOnly("/* this is a comment */ SELECT 1")
      ).not.toThrow();
    });

    it("strips line comments before checking", () => {
      expect(() =>
        assertReadOnly("-- this is a comment\nSELECT 1")
      ).not.toThrow();
    });

    it("handles leading whitespace", () => {
      expect(() => assertReadOnly("   \n  SELECT 1")).not.toThrow();
    });
  });

  describe("should REJECT write statements", () => {
    it("rejects INSERT", () => {
      expect(() =>
        assertReadOnly("INSERT INTO t VALUES (1)")
      ).toThrow("Unsafe SQL rejected");
    });

    it("rejects UPDATE", () => {
      expect(() =>
        assertReadOnly("UPDATE t SET x = 1")
      ).toThrow("Unsafe SQL rejected");
    });

    it("rejects DELETE", () => {
      expect(() =>
        assertReadOnly("DELETE FROM t WHERE id = 1")
      ).toThrow("Unsafe SQL rejected");
    });

    it("rejects DROP", () => {
      expect(() => assertReadOnly("DROP TABLE t")).toThrow(
        "Unsafe SQL rejected"
      );
    });

    it("rejects ALTER", () => {
      expect(() =>
        assertReadOnly("ALTER TABLE t ADD COLUMN x int")
      ).toThrow("Unsafe SQL rejected");
    });

    it("rejects CREATE", () => {
      expect(() =>
        assertReadOnly("CREATE TABLE t (id int)")
      ).toThrow("Unsafe SQL rejected");
    });

    it("rejects TRUNCATE", () => {
      expect(() => assertReadOnly("TRUNCATE t")).toThrow(
        "Unsafe SQL rejected"
      );
    });

    it("rejects empty string", () => {
      expect(() => assertReadOnly("")).toThrow("Unsafe SQL rejected");
    });

    it("rejects whitespace-only", () => {
      expect(() => assertReadOnly("   \n  \t  ")).toThrow("Unsafe SQL rejected");
    });

    it("rejects comment-only (no actual statement)", () => {
      expect(() => assertReadOnly("-- just a comment")).toThrow(
        "Unsafe SQL rejected"
      );
    });
  });
});
