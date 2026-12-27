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
| Domanda per un altro team o persona | `brain question add --to <gruppo>`; `brain question export --to <gruppo> --out <cartella>/` scrive un file nuovo con le sole aperte da inviare; il file compilato torna con `brain question import <file> --to <gruppo>`; poi le risposte non più necessarie vanno segnate `--status superseded` e quelle che cambiano il rilasciato `--status changes-released` (`brain question done`) |
| Lezione a fine lavoro | `brain distil "<lezione>"` mostra le righe che la dicono già e dove può andare: la repo (come ci si lavora), la memoria dell'agente (preferenze dell'utente), il vault (conoscenza del progetto), questa macchina (percorsi, strumenti) |
| Riepilogo per chi non usa il vault | `brain recap --since <tag o data> --audience "<chi>"`: lavoro chiuso, commit e note cambiate; scrivi solo ciò che notano, poi cosa arriva dopo e cosa serve da loro |
| Ciò che una prova o una sessione ha trovato, da distillare dopo | `brain report add "<titolo>" --text "…" --distil "<lezione> → <destinazione>"`; `brain distil --reports` raccoglie le righe aperte di tutti, `brain report mark` le spunta |
| Lavoro lasciato a un'altra sessione | `brain hand-off add "<titolo>" --text "<a che punto è, cosa manca>"`; chi lo prende lo chiude con `brain hand-off done "<nome>" --answer "…"` |
| Qualcosa di pronto ma ancora spento, o un valore solo provvisorio | `brain switch add "<cosa>" [--decides "<chi>"] [--placeholder]` |
| Qualcosa che deve restare vero | `brain rule add "<regola>" --check "<come si vede>"`; `brain rule list --due` elenca quelle che nessuno controlla da 90 giorni |
| Lavoro in corso | checkpoint (Stato / Next / Aperto) della tua sezione di sessione nella daily |

## Hub di progetto
`20_Projects/<progetto>.md`: riepilogo di 2–4 frasi, poi solo le sezioni con contenuto reale tra Stack, Struttura, Build / run / release (o Workflow), Convenzioni, Gotcha, Stato. `## Repo` è generato da `brain bootstrap`: non modificarlo.

## Flusso bug
sintomo → repro → evidenze → causa (candidata, poi confermata) → fix → checklist di verifica → lezione nella feature.

## Flusso feature
idea → feature `proposed` + task → In Progress → Completed → feature `available`, tabella di implementazione ✅🟡❌🔒 aggiornata.

## Verifica delle note di stato
`brain audit` elenca le note con ❌ 🟡 ❓ o TODO aperti, dalla più vecchia. Controlla ogni riga sul codice; segna ciò che hai verificato con `brain note verify "<nota>" "<riga>" --proof "<commit, test o file>"` (scrive ` — verificato il <data>: <prova>`), spunta i TODO fatti con `brain note tick`. Mai cancellare la riga.

## Agenti e sessioni in parallelo
Ogni agente che scrive il vault usa la CLI con `--agent <nome>` e prima lancia `brain note claim "<nota>"` per le note che gestisce, `brain note release` alla fine. Una nota con claim rifiuta le scritture CLI degli altri agenti (exit 9).
Una card su cui lavora una sola sessione: `brain task take "<nome>"`; `brain sessions` elenca chi lavora su cosa.
Una risorsa che può usare una sola sessione alla volta (una macchina di build, un upload, un dispositivo di test): `brain claim <nome> --note "<perché>" [--until done|HH:MM|2h]` prima di usarla, `brain release <nome>` dopo. Ogni sessione vede i claim all'avvio e quando cambiano; exit 9 vuol dire che la tiene un'altra sessione: aspetta, o chiedi.

## Dove va il tempo
`brain step start "<passo>"` prima di un lavoro lungo (una build, un deploy, i test), `brain step end` dopo; `brain timeline` elenca i passi con la durata, i buchi non tracciati e le righe dei checkpoint.
