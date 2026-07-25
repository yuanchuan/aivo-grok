# aivo-grok

An [aivo](https://github.com/yuanchuan/aivo) plugin that runs xAI's **`grok`** CLI
on aivo-managed keys, models, and endpoints.

## Install

```sh
aivo plugins install github:yuanchuan/aivo-grok
```

## Usage

```
aivo grok                       # launch grok on your active aivo key
aivo grok -k <id> -m <model>    # pick a key and model
aivo grok -p "explain this bug" # one-shot (grok's headless mode)
```

Launches share one aivo-managed `GROK_HOME` at `<aivo config dir>/grok-home`, so grok
remembers what it keeps there — sessions (`--resume`, `-c`, `grok sessions`), folder
trust, cross-session memory, installed grok plugins — while each launch still gets its
own leader socket. `aivo grok doctor` prints the home and what it remembers. Setting
your own `GROK_HOME` opts out: that home is never written to.

## License

MIT
