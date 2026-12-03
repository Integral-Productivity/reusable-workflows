Feature: Each plugin catalog serves only plugins from its allowed kind of source
  The operator keeps three plugin catalogs apart by where their plugins come
  from. First party means the Integral-Productivity GitHub organization. A
  catalog turns its rule on with the `sourcing` input of the reusable catalog
  integrity workflow. A copied folder counts as coming from the repo its
  publish receipt names.

  Scenario: The labs catalog rejects a third-party plugin (rule 1)
    Given a catalog audited with sourcing "first-party-public"
    And an entry whose source is the GitHub repo "EveryInc/compound-engineering-plugin"
    When the catalog integrity audit runs
    Then the audit fails with rule "sourcing-third-party" for that entry

  Scenario: The labs catalog rejects a plugin from a private first-party repo (rule 2)
    Given a catalog audited with sourcing "first-party-public"
    And an entry whose source is the first-party repo "Integral-Productivity/demo-claude-plugin"
    And GitHub reports that repo as not public
    When the catalog integrity audit runs
    Then the audit fails with rule "sourcing-not-public" for that entry

  Scenario: The labs catalog accepts a plugin from a public first-party repo
    Given a catalog audited with sourcing "first-party-public"
    And an entry whose source is a first-party repo that GitHub reports as public
    When the catalog integrity audit runs
    Then the audit passes

  Scenario: A repo whose visibility cannot be read fails closed
    Given a catalog audited with sourcing "first-party-public"
    And an entry whose source is a first-party repo
    And GitHub cannot be reached for that repo
    When the catalog integrity audit runs
    Then the audit fails with rule "sourcing-unreadable" for that entry

  Scenario: The partners catalog rejects a first-party plugin (rule 3)
    Given a catalog audited with sourcing "third-party"
    And an entry whose source is the first-party repo "Integral-Productivity/demo-claude-plugin"
    When the catalog integrity audit runs
    Then the audit fails with rule "sourcing-first-party" for that entry

  Scenario: The internal catalog rejects a third-party plugin (rule 4)
    Given a catalog audited with sourcing "first-party"
    And an entry whose git-subdir source is "https://github.com/wshobson/agents.git"
    When the catalog integrity audit runs
    Then the audit fails with rule "sourcing-third-party" for that entry

  Scenario: The internal catalog judges a copied folder by its receipt
    Given a catalog audited with sourcing "first-party"
    And a copied folder whose publish receipt names a third-party source repo
    When the catalog integrity audit runs
    Then the audit fails with rule "sourcing-third-party" for that folder

  Scenario: A catalog with no sourcing input keeps today's behaviour
    Given a catalog audited with no sourcing input
    And an entry from a third-party repo
    When the catalog integrity audit runs
    Then the audit passes with an "other-source" warning only

  Scenario: The internal catalog flags a cross-repo plugin from a private repo (G2)
    The claude.ai account skips cross-repo sources that point at private repos,
    so such a plugin never loads. The check starts as a warning.
    Given a catalog audited with cross-repo-public "warn"
    And a cross-repo entry whose repo GitHub reports as not public
    When the catalog integrity audit runs
    Then the audit passes with a "cross-repo-not-public" warning for that entry

  Scenario: A copied folder is not a cross-repo source (G2)
    Given a catalog audited with cross-repo-public "error"
    And a copied folder whose receipt names a private repo
    When the catalog integrity audit runs
    Then the audit passes

  Scenario: The cross-repo rule can fail the audit once the catalog is clean (G2)
    Given a catalog audited with cross-repo-public "error"
    And a cross-repo entry whose repo GitHub reports as not public
    When the catalog integrity audit runs
    Then the audit fails with rule "cross-repo-not-public" for that entry
