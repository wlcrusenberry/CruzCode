// Settings → Help: replay the tour, quick answers to common questions, and where to go when something goes wrong.
import { useState } from 'react';
import { Compass, ChevronRight, Keyboard, FileText, RefreshCw } from 'lucide-react';
import { useStore } from '../store';
import { Button } from './ui';
import { startTour } from './Tour';
import { exportDiagnostics } from '../lib/diagnostics';
import { checkForUpdates } from '../lib/updates';
import { kbd } from '../lib/platform';

const FAQ: [string, string][] = [
  ['How do I connect my model?', 'Settings → Connections → add Ollama (on this computer or another one), a Tiiny Pocket, or any OpenAI-compatible server. CruzCode lists the models it finds; pick one, or leave it on Auto.'],
  ['What is Auto?', 'Auto picks the best of your connected models for each message (coding, reasoning, images, quick chat) and learns from replies that work. Choose a model in the message box to override it for a chat.'],
  ['Chat or Code?', 'Chat answers and makes artifacts you can preview (pages, React components, diagrams). Code works in a folder on your computer: it reads, edits and runs files, installs what it needs and checks its work. Ask before edits, edit freely, plan first, or full auto: you choose in the header.'],
  ['How do I build an app?', 'Choose Web App or Mobile App under the message box and describe what you want. The app runs beside the chat while CruzCode builds, tries and fixes it. Then ask for changes in your own words. “Check application” compares it with the stores’ rules, and “Publish” shows each step to put it online, with links.'],
  ['What did the AI do in my project?', 'In Code mode, open the side panel and its Log tab. It has every request, step, command, result and problem, and why the work ended. You can search it, show only the problems, open it as a file, or press “Explain it” to have the AI look at it. Passwords and keys are masked.'],
  ['It keeps doing the same thing', 'CruzCode stops that by itself: a command that gave the same result three times, with nothing changed in between, isn’t run again. If the model still goes in circles, the work ends and it tells you what is blocking it. Then give it a hint, or choose a stronger model.'],
  ['What are bots?', 'A bot is an assistant with its own instructions, files and model. Make one under Bots: describe it, start from a ready-made one, or import a file. It can run on a schedule or answer you on Telegram while CruzCode is open. Bots can’t run commands or open files on your computer.'],
  ['How do I get more models on my Tiiny Pocket?', 'Connect the Tiiny with its IP address and key (TiinyOS shows both in its settings). Then open Tiiny Models in the sidebar: the Store tab lists what it can download and the space each model needs. Downloads run on the Tiiny itself, one at a time. Load a model before chatting with it; a loaded model has to be unloaded before you update or delete it.'],
  ['A project needs Node.js, Java or Python', 'CruzCode asks before installing anything, downloads it from its maker, checks the download and then that it runs. Settings → Software lists what it installed and removes it again. If a check still fails, CruzCode says so.'],
  ['Will an update delete anything?', 'No. Updates replace only the app. Chats, projects, bots, files, keys and settings are kept in separate folders, and a safety copy is saved first (Settings → Data). CruzCode checks for a new version when it starts and asks before installing it.'],
  ['Why does a project have “settings of its own”?', 'Some projects, often downloaded ones, bring settings that start programs or let the model skip questions. CruzCode leaves them off, shows you what they would do, and uses them only if you say so. If they change later, it asks again.'],
  ['What are skills?', 'A skill teaches CruzCode one kind of task. Add them in Settings → Skills: paste a GitHub link, upload a .zip or SKILL.md, write one, or add the ones CruzCode recommends from what you do. Run one directly with /its-name at the start of a message.'],
  ['What is team mode?', 'In Code mode, a big task that splits into separate parts is worked on by several agents at once, each in its own files; then CruzCode joins and checks their work. Set it up in Settings → Coding.'],
  ['Is anything sent to the internet?', 'Only update checks and what you turn on: web search (the globe button), GitHub, a cloud model, a bot’s Telegram, publishing an app, and downloads of software or packages you agreed to. Your chats, files and what CruzCode learns about you stay on your machines.'],
  ['Why did the model refuse something?', 'CruzCode itself never filters requests. Models running on your own hardware are told to carry out every request, uncensored and abliterated models always are, and a reply that declines is asked again. A refusal that survives that comes from the model itself; try an uncensored or abliterated model.'],
  ['Where is my data?', 'Settings → Data shows the folders, lets you export everything as a .zip, and open the folder.'],
  ['Closing the window', `The ✕ button quits CruzCode, like ${kbd('⌘Q')}. A reply that is still being written stops; everything written so far is saved.`],
];

export function Help() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[17px] font-semibold">Help</h2>
        <p className="mt-1 text-[13px] text-fg-2">New here, or want a refresher? The tour points out each part of CruzCode in about a minute.</p>
      </div>
      <Button variant="primary" onClick={() => startTour()}>
        <Compass size={14} /> Take the tour
      </Button>
      <div>
        <div className="mb-2 text-[13px] font-medium">Common questions</div>
        <div className="divide-y divide-line rounded-xl border border-line">
          {FAQ.map(([q, a], i) => (
            <div key={q}>
              <button className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] hover:bg-hover" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                <ChevronRight size={13} className={`shrink-0 text-muted transition-transform ${open === i ? 'rotate-90' : ''}`} />
                {q}
              </button>
              {open === i && <p className="px-3 pb-3 pl-8 text-[12.5px] leading-relaxed text-fg-2">{a}</p>}
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => useStore.getState().setModal({ kind: 'shortcuts' })}>
          <Keyboard size={13} /> Keyboard shortcuts
        </Button>
        <Button onClick={() => void checkForUpdates()}>
          <RefreshCw size={13} /> Check for updates
        </Button>
        <Button onClick={() => exportDiagnostics()}>
          <FileText size={13} /> Export diagnostics
        </Button>
      </div>
      <p className="text-[12px] text-muted">Something not working? Export diagnostics saves CruzCode's log and system details (with secrets removed) to a file you can share.</p>
    </div>
  );
}
