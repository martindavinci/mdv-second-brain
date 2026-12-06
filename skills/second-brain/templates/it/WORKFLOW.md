# Workflow

## Intake
Classifica ogni lavoro: bug, feature, refactor, roadmap, domanda. Indica il progetto (un hub in `20_Projects/`) o nessuno.
Lavoro pianificato o chiesto per dopo → subito una card task (todo), non solo una riga in una nota o nel checkpoint.
Domande, letture, esplorazione e ritocchi banali non creano nulla.

## Dove va cosa
| Contenuto | Destinazione |
|---|---|
| Lavoro da changelog (feature nuova, cambio di comportamento, refactor rilevante) | nota task nei `Tasks/` del progetto + card; In Progress mentre si lavora, Completed alla fine, poi distillazione nella feature |
| Bug o problema azionabile | nota issue negli `Issues/` del progetto + card; risolto → Completed + lezione nella feature |
| Osservazione non confermata | log della tua sezione di sessione nella daily |
| Idea non decisa | riga in `00_Inbox/Ideas.md`, mai una card |
| Scoperta su una feature, un task o un'issue | una sezione di quella nota |
| Conoscenza del progetto (architettura, build/run/release, convenzioni, gotcha, how-to) | hub del progetto; se lunga → `<progetto> — <Argomento>.md` nella cartella del progetto |
| Runbook di un progetto (deploy, release, restore, rotazione chiavi: passi da eseguire) | `<progetto> — Runbook <argomento>.md` nella cartella del progetto, linkato dall'hub in build/run/release |
| Scoperta trasversale | una riga in `MEMORY.md`, o una nota sciolta in `10_Notes/` |
| Playbook: ricetta per una famiglia di progetti | nota in `10_Notes/` con `type: playbook`, righe di controllo (vedi TOOLS.md), collegata ai progetti con `brain project playbook` |
| Post mortem | lezioni nella feature + `<progetto> — Post Mortem <data>.md` |
| Spec o plan scritti in chat | sintesi nella feature (riepilogo, regole, decisioni aperte, fonti) + TODO nel task; mai copia integrale |
| Decisione stabile | una riga in `DECISIONS.md` + dettagli nella nota linkata |
| Domanda per un altro team o persona | `brain question add --to <gruppo>`; `brain question export --to <gruppo>` dà il markdown da inviare |
| Lavoro in corso | checkpoint (Stato / Next / Aperto) della tua sezione di sessione nella daily |

## Hub di progetto
`20_Projects/<progetto>.md`: riepilogo di 2–4 frasi, poi solo le sezioni con contenuto reale tra Stack, Struttura, Build / run / release (o Workflow), Convenzioni, Gotcha, Stato. `## Repo` è generato da `brain bootstrap`: non modificarlo.

## Flusso bug
sintomo → repro → evidenze → causa (candidata, poi confermata) → fix → checklist di verifica → lezione nella feature.

## Flusso feature
idea → feature `proposed` + task → In Progress → Completed → feature `available`, tabella di implementazione ✅🟡❌🔒 aggiornata.

## Verifica delle note di stato
`brain audit` elenca le note con ❌ 🟡 ❓ o TODO aperti, dalla più vecchia. Controlla ogni riga sul codice; segna ciò che hai verificato con `brain note verify "<nota>" "<riga>" --proof "<commit, test o file>"` (scrive ` — verificato il <data>: <prova>`), spunta i TODO fatti con `brain note tick`. Mai cancellare la riga.

## Agenti in parallelo
Ogni agente che scrive il vault usa la CLI con `--agent <nome>` e prima lancia `brain note claim "<nota>"` per le note che gestisce, `brain note release` alla fine. Una nota con claim rifiuta le scritture CLI degli altri agenti (exit 9).
