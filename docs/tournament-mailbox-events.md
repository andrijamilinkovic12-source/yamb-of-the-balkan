# Turnir — poruke u Pošti

## Prioriteti

| Kome stiže poruka | Povod |
|---|---|
| Svim igračima | Potvrđen termin predstojećeg finala ili promena potvrđenog termina. |
| Svim igračima | Šampion turnira ili zatvaranje turnira bez pobednika. |
| Samo učesniku koji treba da reaguje | Zahtev i poslednji poziv za potvrdu spremnosti, novi par, predlog termina, potvrđen termin meča, potreba da se meč ponovi. Finalisti vide zajedničku objavu potvrđenog termina finala. |
| Samo pogođenim učesnicima | Propušten rok za predlog ili odgovor, propušten dogovoren termin i poslednji aktivni sat pred krajnji rok. Završeni mečevi i mečevi u toku ne pokreću ova upozorenja. |
| Samo pogođenim učesnicima | Rezultat četvrtfinala ili polufinala, obrazložena tehnička ili disciplinska odluka, produženje roka, povlačenje, istek prijave, otkazivanje i povraćaj kotizacije. |
| Primaocu nagrade | Privatna potvrda stvarne uplate. Finalisti ne dobijaju dodatnu običnu poruku o rezultatu uz proglašenje i potvrdu isplate. |

Početni parovi, pregledi završenih rundi, slobodni prolazi i obične potvrde prijave i spremnosti prate se u sobi Turnir. Pošta preskače podsetnike na polovini roka, šest sati pre isteka i 30 ili pet minuta pre meča. Ova pravila se odnose na Poštu. Turnirski raspored, pravila, isplate i mobilna push obaveštenja imaju zasebnu logiku.

## Aktuelnost i istorija

Za novu objavu rezultata, proglašenja, rekorda i pripremljenih statističkih poruka važi rok kraći od 24 sata od izvornog događaja. Ponovni pokušaj dostave zadržava izvorno vreme. Za objavu šampiona Kvartalne lige proverava se i trenutak zaključenja kvartala, čak i ako se arhiva prvi put formira danas. Budući potvrđeni termin finala i upozorenje o obavezi koja još traje proveravaju se prema živom stanju turnira.

Novi obračun može upisati potvrdu za dukate koji su upravo uplaćeni. Već primljene, arhivirane i obrisane poruke zadržavaju svoje stanje. Postojeće vrste i prevodi služe i za čitanje istorije na srpskom i engleskom.

Obrada koristi stabilne identifikatore poruka po događaju i primaocu. Provere pravila i dostave su u `scripts/test-tournament-mailbox.cjs`, `scripts/test-tournament-mail-warnings.cjs`, `scripts/test-player-mailbox.cjs` i `scripts/test-mailbox-leaderboard.cjs`.
