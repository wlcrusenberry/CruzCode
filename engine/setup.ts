// First-run setup: connect to a Tiiny Pocket or any OpenAI-compatible server, test it, pick a model.
import { Provider, friendly } from './provider.ts';
import { saveGlobalConfig, DEFAULT_CONFIG, loadGlobalConfig } from './config.ts';
import type { Config, Profile } from './config.ts';
import { ask, choose, color, println, spinner } from './ui.ts';

export async function runSetup(existing?: Config): Promise<Config> {
  const cfg: Config = existing ?? loadGlobalConfig() ?? { ...DEFAULT_CONFIG, profiles: {} };
  println(color.bold('\nConnect Cruz-Vibe to your model\n'));
  println(color.gray('Cruz-Vibe talks only to the endpoint you set here. Nothing goes anywhere else.\n'));

  const kind = await choose('What will it use?', [
    `Tiiny Pocket ${color.gray('(the device on your network or USB cable)')}`,
    `Another OpenAI-compatible server ${color.gray('(Ollama, LM Studio, llama.cpp, vLLM, LocalAI, a cloud URL, …)')}`,
  ]);

  const p: Profile = { type: kind === 0 ? 'tiiny' : 'openai', url: '' };
  if (p.type === 'tiiny') {
    println(color.gray('\nThe address is in TiinyOS → avatar → Settings → Networks (e.g. 192.168.1.50).'));
    println(color.gray('On a computer running TiinyOS you can also use http://openai.api.tiiny.'));
    p.url = (await ask(`Device address: `)) || 'http://openai.api.tiiny';
    println(color.gray('The key is in TiinyOS → avatar → Settings → API Key (click the copy icon).'));
    p.apiKey = (await ask('API key: ')) || undefined;
  } else {
    println(color.gray('\nExamples: http://localhost:11434/v1 (Ollama) · http://localhost:1234/v1 (LM Studio) · http://localhost:8080/v1 (llama.cpp)'));
    p.url = (await ask('Base URL (ending in /v1) [http://localhost:11434/v1]: ')) || 'http://localhost:11434/v1';
    p.apiKey = (await ask('API key (enter if none): ')) || undefined;
  }

  const prov = new Provider(p);
  spinner.start('Testing the connection…');
  let models: Awaited<ReturnType<Provider['listModels']>> = [];
  try {
    models = await prov.listModels();
    spinner.stop();
    println(color.green(`✓ Connected. ${models.length} model(s) available${models.some((m) => m.loaded) ? `, ${models.filter((m) => m.loaded).length} loaded` : ''}.`));
  } catch (e: any) {
    spinner.stop();
    println(color.red(`✗ ${friendly(e)}`));
    const k = await choose('Save it anyway?', ['Yes, I will fix the device later', 'No, start over']);
    if (k === 1) return runSetup(existing);
  }

  if (models.length) {
    const opts = models.map((m) => `${m.id}${m.loaded ? color.green(' (loaded)') : ''}`);
    const auto = p.type === 'tiiny' ? ['auto: whichever chat model is loaded'] : [];
    const k = await choose('\nWhich model?', [...auto, ...opts], 0);
    p.model = auto.length && k === 0 ? 'auto' : models[k - auto.length].id;
  } else {
    p.model = (await ask('Model id (or "auto"): ')) || 'auto';
  }

  println(color.gray('\nThe context window is how much text the model can take at once. Check your model card; 32768 is a safe guess.'));
  const ctx = Number(await ask('Context window in tokens [32768]: '));
  p.contextWindow = Number.isFinite(ctx) && ctx > 1000 ? ctx : 32768;

  const name = (await ask(`Name for this connection [${p.type === 'tiiny' ? 'tiiny' : 'custom'}]: `)) || (p.type === 'tiiny' ? 'tiiny' : 'custom');
  cfg.profiles[name] = p;
  cfg.activeProfile = name;
  saveGlobalConfig(cfg);
  println(color.green(`\n✓ Saved as "${name}". Change it any time with /endpoint, or edit ~/.cruz/config.json.\n`));
  return cfg;
}
