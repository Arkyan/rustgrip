import { describe, expect, it } from "vitest";
import { redactSecrets } from "./redact";

const my = (sql: string) => redactSecrets(sql, "mysql");
const pg = (sql: string) => redactSecrets(sql, "postgres");

describe("redactSecrets: MySQL / MariaDB", () => {
  it("CREATE / ALTER USER ... IDENTIFIED BY", () => {
    expect(my("CREATE USER 'bob'@'%' IDENTIFIED BY 's3cret'")).toBe("CREATE USER 'bob'@'%' IDENTIFIED BY '***'");
    expect(my("alter user bob identified by 'x'")).toBe("alter user bob identified by '***'");
    expect(my("CREATE USER IF NOT EXISTS bob IDENTIFIED BY \"dq\"")).toBe("CREATE USER IF NOT EXISTS bob IDENTIFIED BY '***'");
    expect(my("CREATE OR REPLACE USER bob IDENTIFIED BY 'x'")).toBe("CREATE OR REPLACE USER bob IDENTIFIED BY '***'");
  });

  it("quoting variants: doubled quotes, backslash escapes, introducers", () => {
    expect(my("CREATE USER bob IDENTIFIED BY 'it''s \\' ; still'; SELECT 'keep'")).toBe("CREATE USER bob IDENTIFIED BY '***'; SELECT 'keep'");
    expect(my("CREATE USER bob IDENTIFIED BY _utf8mb4'x'")).toBe("CREATE USER bob IDENTIFIED BY '***'");
    expect(my("CREATE USER bob IDENTIFIED BY N'x'")).toBe("CREATE USER bob IDENTIFIED BY '***'");
  });

  it("plugins, hashes, old and multiple passwords", () => {
    expect(my("CREATE USER bob IDENTIFIED WITH caching_sha2_password BY 'pw'")).toBe("CREATE USER bob IDENTIFIED WITH caching_sha2_password BY '***'");
    expect(my("CREATE USER bob IDENTIFIED WITH mysql_native_password AS '*2470C0C06DEE'")).toBe(
      "CREATE USER bob IDENTIFIED WITH mysql_native_password AS '***'",
    );
    expect(my("GRANT ALL ON db.* TO bob IDENTIFIED BY PASSWORD '*2470C0'")).toBe("GRANT ALL ON db.* TO bob IDENTIFIED BY PASSWORD '***'");
    expect(my("CREATE USER bob IDENTIFIED VIA ed25519 USING PASSWORD('pw')")).toBe("CREATE USER bob IDENTIFIED VIA ed25519 USING PASSWORD('***')");
    expect(my("ALTER USER bob IDENTIFIED BY 'new' REPLACE 'old' RETAIN CURRENT PASSWORD")).toBe(
      "ALTER USER bob IDENTIFIED BY '***' REPLACE '***' RETAIN CURRENT PASSWORD",
    );
    expect(my("CREATE USER a IDENTIFIED BY 'x', b IDENTIFIED BY 'y' PASSWORD EXPIRE")).toBe("CREATE USER a IDENTIFIED BY '***', b IDENTIFIED BY '***' PASSWORD EXPIRE");
  });

  it("GRANT ... IDENTIFIED BY keeps the user and host", () => {
    expect(my("GRANT SELECT ON db.* TO 'bob'@'localhost' IDENTIFIED BY 'pw' WITH GRANT OPTION")).toBe(
      "GRANT SELECT ON db.* TO 'bob'@'localhost' IDENTIFIED BY '***' WITH GRANT OPTION",
    );
    expect(my("GRANT SELECT ON db.* TO 'bob'@'%' AS 'admin'@'%'")).toBe("GRANT SELECT ON db.* TO 'bob'@'%' AS 'admin'@'%'");
  });

  it("SET PASSWORD in its forms", () => {
    expect(my("SET PASSWORD = 'pw'")).toBe("SET PASSWORD = '***'");
    expect(my("SET PASSWORD FOR 'bob'@'%' = 'pw'")).toBe("SET PASSWORD FOR 'bob'@'%' = '***'");
    expect(my("set password for bob = password('pw')")).toBe("set password for bob = password('***')");
    expect(my("SET PASSWORD FOR bob = OLD_PASSWORD('pw')")).toBe("SET PASSWORD FOR bob = OLD_PASSWORD('***')");
  });

  it("CREATE SERVER options and replication credentials", () => {
    expect(my("CREATE SERVER s FOREIGN DATA WRAPPER mysql OPTIONS (USER 'u', PASSWORD 'pw', HOST 'h', PORT 3306)")).toBe(
      "CREATE SERVER s FOREIGN DATA WRAPPER mysql OPTIONS (USER 'u', PASSWORD '***', HOST 'h', PORT 3306)",
    );
    expect(my("CHANGE MASTER TO MASTER_HOST='h', MASTER_USER='u', MASTER_PASSWORD='pw'")).toBe(
      "CHANGE MASTER TO MASTER_HOST='h', MASTER_USER='u', MASTER_PASSWORD='***'",
    );
    expect(my("CHANGE REPLICATION SOURCE TO SOURCE_PASSWORD = 'pw'")).toBe("CHANGE REPLICATION SOURCE TO SOURCE_PASSWORD = '***'");
    expect(my("START REPLICA USER='u' PASSWORD='pw'")).toBe("START REPLICA USER='u' PASSWORD='***'");
  });

  it("is case, newline and comment tolerant", () => {
    expect(my("create\n  user bob\n  identified\n  by\n  'pw'")).toBe("create\n  user bob\n  identified\n  by\n  '***'");
    expect(my("/* hi */ -- note\nCREATE USER bob IDENTIFIED BY /* c */ 'pw' # end")).toBe("/* hi */ -- note\nCREATE USER bob IDENTIFIED BY /* c */ '***' # end");
  });
});

describe("redactSecrets: Postgres", () => {
  it("CREATE / ALTER ROLE | USER ... PASSWORD", () => {
    expect(pg("CREATE ROLE app LOGIN PASSWORD 'pw' VALID UNTIL '2030-01-01'")).toBe("CREATE ROLE app LOGIN PASSWORD '***' VALID UNTIL '2030-01-01'");
    expect(pg("ALTER USER app WITH ENCRYPTED PASSWORD 'pw'")).toBe("ALTER USER app WITH ENCRYPTED PASSWORD '***'");
    expect(pg("create user \"App\" with password 'p''w'")).toBe("create user \"App\" with password '***'");
    expect(pg("CREATE GROUP g PASSWORD 'pw'")).toBe("CREATE GROUP g PASSWORD '***'");
    expect(pg("ALTER ROLE app PASSWORD NULL")).toBe("ALTER ROLE app PASSWORD NULL");
  });

  it("E'' strings, dollar quotes, and a backslash that doesn't escape", () => {
    expect(pg("ALTER ROLE app PASSWORD E'a\\'b'")).toBe("ALTER ROLE app PASSWORD '***'");
    expect(pg("ALTER ROLE app PASSWORD $$p'w$$")).toBe("ALTER ROLE app PASSWORD '***'");
    expect(pg("ALTER ROLE app PASSWORD $x$pw$x$")).toBe("ALTER ROLE app PASSWORD '***'");
    expect(pg("ALTER ROLE app PASSWORD 'ends\\'; SELECT 'keep\\'")).toBe("ALTER ROLE app PASSWORD '***'; SELECT 'keep\\'");
  });

  it("user mappings and subscriptions", () => {
    expect(pg("CREATE USER MAPPING FOR app SERVER s OPTIONS (user 'u', password 'pw')")).toBe(
      "CREATE USER MAPPING FOR app SERVER s OPTIONS (user 'u', password '***')",
    );
    expect(pg("ALTER USER MAPPING FOR app SERVER s OPTIONS (SET password 'pw')")).toBe("ALTER USER MAPPING FOR app SERVER s OPTIONS (SET password '***')");
    expect(pg("CREATE SUBSCRIPTION sub CONNECTION 'host=h dbname=d password=pw user=u' PUBLICATION p")).toBe(
      "CREATE SUBSCRIPTION sub CONNECTION 'host=h dbname=d password=*** user=u' PUBLICATION p",
    );
  });

  it("keeps settings that only mention passwords", () => {
    const sql = "ALTER ROLE app SET password_encryption = 'scram-sha-256'";
    expect(pg(sql)).toBe(sql);
  });
});

describe("redactSecrets: scripts and false positives", () => {
  it("only touches the statements that carry a secret", () => {
    const sql = "SELECT 'IDENTIFIED BY x';\nCREATE USER bob IDENTIFIED BY 'pw';\nUPDATE t SET password = 'kept' WHERE id = 1;\nALTER ROLE r PASSWORD 'pw2'";
    expect(redactSecrets(sql)).toBe(
      "SELECT 'IDENTIFIED BY x';\nCREATE USER bob IDENTIFIED BY '***';\nUPDATE t SET password = 'kept' WHERE id = 1;\nALTER ROLE r PASSWORD '***'",
    );
  });

  it("leaves ordinary queries as they are", () => {
    for (const sql of [
      "SELECT password FROM users WHERE password = 'abc'",
      "SELECT * FROM users WHERE name = 'IDENTIFIED BY' ORDER BY password",
      "INSERT INTO accounts (user, password) VALUES ('bob', 'pw')",
      "UPDATE users SET password = PASSWORD('x')",
      "CREATE TABLE users (password VARCHAR(64) DEFAULT 'changeme')",
      "SELECT 1; -- SET PASSWORD = 'x'",
      "GRANT SELECT ON t TO bob",
      "CREATE USER bob",
      "",
    ]) {
      expect(my(sql)).toBe(sql);
      expect(pg(sql)).toBe(sql);
    }
  });

  it("ignores keywords inside comments and strings", () => {
    const sql = "/* CREATE USER x IDENTIFIED BY 'pw' */ SELECT 1";
    expect(my(sql)).toBe(sql);
  });
});

describe("redactSecrets: Redis", () => {
  const rd = (cmd: string) => redactSecrets(cmd, "redis");

  it("AUTH and HELLO ... AUTH", () => {
    expect(rd("AUTH s3cret")).toBe("AUTH ***");
    expect(rd("auth admin s3cret")).toBe("auth admin ***");
    expect(rd('AUTH "pass with space"')).toBe("AUTH ***");
    expect(rd("HELLO 3 AUTH default s3cret SETNAME app")).toBe("HELLO 3 AUTH default *** SETNAME app");
    expect(rd("HELLO 3")).toBe("HELLO 3");
  });

  it("CONFIG SET requirepass / masterauth, other parameters kept", () => {
    expect(rd("CONFIG SET requirepass s3cret")).toBe("CONFIG SET requirepass ***");
    expect(rd("config set maxmemory 1gb masterauth 'pw' requirepass x")).toBe("config set maxmemory 1gb masterauth *** requirepass ***");
    expect(rd("CONFIG SET maxmemory 1gb")).toBe("CONFIG SET maxmemory 1gb");
    expect(rd("CONFIG GET requirepass")).toBe("CONFIG GET requirepass");
  });

  it("ACL SETUSER passwords and hashes, the sign kept", () => {
    expect(rd("ACL SETUSER bob on >s3cret ~cache:* +get")).toBe("ACL SETUSER bob on >*** ~cache:* +get");
    expect(rd("ACL SETUSER bob #5e884898da28 <old !abc")).toBe("ACL SETUSER bob #*** <*** !***");
    expect(rd('ACL SETUSER bob ">with space"')).toBe("ACL SETUSER bob >***");
    expect(rd("ACL SETUSER bob nopass")).toBe("ACL SETUSER bob nopass");
  });

  it("MIGRATE AUTH / AUTH2", () => {
    expect(rd("MIGRATE host 6379 k 0 5000 AUTH pw")).toBe("MIGRATE host 6379 k 0 5000 AUTH ***");
    expect(rd("MIGRATE host 6379 \"\" 0 5000 COPY AUTH2 user pw KEYS a b")).toBe('MIGRATE host 6379 "" 0 5000 COPY AUTH2 user *** KEYS a b');
    expect(rd("MIGRATE host 6379 \"\" 0 5000 KEYS auth pw")).toBe('MIGRATE host 6379 "" 0 5000 KEYS auth pw');
  });

  it("each line on its own, everything else untouched", () => {
    expect(rd("SET password s3cret\nAUTH pw\nGET k")).toBe("SET password s3cret\nAUTH ***\nGET k");
    expect(rd("# AUTH pw")).toBe("# AUTH pw");
  });
});
