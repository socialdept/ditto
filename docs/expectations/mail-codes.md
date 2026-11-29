# Email codes

The email scenarios read a code from the message the PDS sends. `mail.codes` sets how ditto finds it: a regular expression, or a list of them, tried in order, and the first match in a message is the code. Without it, ditto looks for the reference PDS's format, `\b[A-Z0-9]{5}-[A-Z0-9]{5}\b`.

A PDS that formats codes another way declares it here instead of failing every email flow:

```yaml
mail:
  # Email verification codes are two groups of six, the rest two groups of five.
  codes: '\b[A-Z0-9]{5,6}-[A-Z0-9]{5,6}\b'
```
