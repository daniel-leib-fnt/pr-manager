- **`local`:** a small change.

{{SMALL_CHANGE_RUBRIC}}

- **`contained`:** changes behavior, but stays inside the topic of the pull request. It touches no public API, no database schema, no build file and no dependency, and nothing that is security-relevant.
- **`structural`:** changes a public API, a database schema, the build, dependencies or security-relevant code, changes the flow of processing (the order of steps, which step sees which data, where values are resolved), or touches files outside the topic of the pull request.

When a change fits two classes, the riskier one counts.
