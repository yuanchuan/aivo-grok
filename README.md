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

## License

MIT
