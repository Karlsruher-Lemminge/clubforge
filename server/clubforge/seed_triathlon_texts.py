"""Texte des Seed-Themas `triathlon` (seed_triathlon.py): Vereinskommunikation eines fiktiven Ausdauersportvereins.

Platzhalter: {titel} Termin, {zeit} Uhrzeit, {ende} Ende (Stunde), {ort} Treffpunkt, {name} Vorname aus der Gruppe,
{wettkampf} Wettkampf, {datum} Tag des Wettkampfs, {n} Zahl, {km} Kilometer, {temp} Wassertemperatur, {plan}
Trainingsplan der Gruppe, {platz} Platzierung, {namen} Aufstellung.

Gesprächsbausteine sind (Saison, Eröffnung, Antworten): Saison None gilt immer, sonst ein Schlüssel aus
seed_triathlon.SEASONS oder ein Monat (1–12). Aus den Antworten werden 0–3 gezogen; sie stehen deshalb jede für sich.
"""

# Trainingsinhalte, mit denen Verantwortliche auf „Was steht heute an?“ antworten
PLANS = {
    "schwimmen": ["Einschwimmen 400 m, dann 10 × 100 m mit 15 Sekunden Pause, zum Schluss 200 m locker.",
                  "Technik: Wasserfassen und Abdruck, dazu 8 × 50 m Beine mit Brett.",
                  "Pyramide 100 – 200 – 300 – 200 – 100 m, die Hunderter im Wettkampftempo.",
                  "Lange Serie: 3 × 800 m, Pause 30 Sekunden. Wer will, mit Paddles.",
                  "Sprints: 16 × 25 m vollgas, dazwischen 25 m locker."],
    "freiwasser": ["Zwei Runden zur gelben Boje und zurück, gut 1.500 m.",
                   "Orientierung üben: alle sechs Züge kurz nach vorn schauen.",
                   "Startsimulation vom Ufer, danach 400 m zügig im Pulk."],
    "rad": ["Gut 60 km Richtung Höhenzug, Schnitt um die 28.",
            "Flach am Fluss entlang, 80 km, Kaffeestopp nach der Hälfte.",
            "Zwei Anstiege am Kamm, wer will, fährt sie zweimal.",
            "Grundlage, 70 km, niemand wird abgehängt."],
    "rolle": ["45 Minuten Sweet Spot, dazwischen zweimal 5 Minuten locker.",
              "Kurze Intervalle: 10 × 1 Minute hart, 1 Minute locker.",
              "Trittfrequenz: Einbeinig und hohe Kadenz, danach 20 Minuten gleichmäßig."],
    "lauf": ["6 × 1.000 m im 10-km-Tempo, 2 Minuten Trabpause.",
             "Lauf-ABC und Steigerungen, danach 3 × 2.000 m.",
             "12 × 400 m, Pause 200 m traben.",
             "Tempodauerlauf, 3 × 3 km mit kurzer Gehpause."],
    "athletik": ["Zirkel mit acht Stationen, je 40 Sekunden Belastung.",
                 "Rumpf, Hüfte, Sprunggelenke – das Übliche, nur härter 😄",
                 "Faszienrolle und Mobilisation, danach Kniebeugen in allen Varianten.",
                 "Sprungkraft: Seilspringen, Hocksprünge, Treppenläufe."],
    "triathlon": ["40 km Rad und direkt danach 5 km Lauf im Wettkampftempo.",
                  "Drei Durchgänge: 10 km Rad, 2 km Lauf.",
                  "Wechsel üben: fünfmal Rad-Lauf-Wechsel auf Zeit, danach locker auslaufen."],
    "wettkampf": ["Koppel: 4 × (5 km Rad + 1 km Lauf) im Renntempo.",
                  "Tempowechsel auf der Bahn, danach Wechseltraining mit Neo.",
                  "Teamzeitfahren üben: Führungswechsel alle 30 Sekunden."],
    "langlauf": ["Skating, viel Einbeinphase und Gleiten.",
                 "Klassisch, die große Runde über den Kamm.",
                 "Rollski: Doppelstock am Anstieg, 6 × 2 Minuten."],
}

# Vor dem Training, für alle Gruppen
BEFORE = [
    ("Wer ist heute dabei?",
     ["Ich!", "Bin dabei, komme aber erst zehn Minuten später.", "Heute leider nicht, sitze noch im Büro.",
      "Klar, bis gleich 👋", "Bin da!", "Ich versuche es, die Bahn ist mal wieder zu spät."]),
    ("Was steht heute an?", ["{plan}"]),
    ("Ich schaffe es heute nicht pünktlich, fangt gern ohne mich an.",
     ["Kein Problem, bis später!", "Alles klar, wir warten nicht 😄", "Wir sind ja eine Weile da."]),
    ("Fährt heute jemand aus der Weststadt mit dem Rad hin? Dann fahren wir zusammen.",
     ["Ich! Treffen um Viertel nach an der Ampel?", "Ich komme heute mit dem Auto, sorry.",
      "Gern, schreib mir, wann du losfährst."]),
    ("Kurzer Hinweis: Heute bitte pünktlich, wir haben nur bis {ende} Uhr.",
     ["👍", "Danke für die Info!", "Alles klar."]),
    ("Ich bringe heute zwei Leute zum Schnuppern mit, ist das okay?",
     ["Klar, je mehr, desto besser!", "Gern, sag ihnen, sie sollen sich am Anfang bei mir melden.",
      "Herzlich willkommen!"]),
]

# Vor dem Training, je Art der Einheit (Gruppe des Termins oder `rolle`, `loipe`)
BEFORE_BY_GROUP = {
    "schwimmen": [
        ("Bahn 3 und 4 sind heute für uns, Bahn 5 nur bis halb.",
         ["Danke!", "Dann teilen wir uns nach Tempo auf.", "Wer schwimmt bei mir auf der schnellen Bahn mit?"]),
        ("Denkt an Pull-Buoy und Paddles, heute gibt's Zugserien.",
         ["Ohje 😅", "Meine Paddles liegen noch im Auto, gut dass du's sagst.", "Hab alles eingepackt."]),
        ("Hat jemand ein Schloss für den Spind übrig? Meins ist kaputt.",
         ["Ich hab eins in der Tasche, kannst du haben.", "Am Eingang gibt's welche für einen Euro."]),
    ],
    "freiwasser": [
        ("Wassertemperatur laut Messstelle heute {temp} Grad.",
         ["Neo an und los!", "Dann ziehe ich die Neoprenhaube auf.", "Perfekt!", "Uff, frisch 🥶"]),
        ("Bitte alle mit Schwimmboje, am Wochenende sind viele Boote auf dem See.",
         ["Klar, meine ist orange und nicht zu übersehen.", "Hat jemand eine zweite zum Leihen?"]),
    ],
    "rad": [
        ("Treffpunkt wie immer am {ort}, Abfahrt pünktlich um {zeit} Uhr.",
         ["Bin da!", "Fahren wir die lange oder die kurze Variante?", "Ich komme mit dem Gravelrad, passt das?",
          "Ich stoße am Ortsausgang dazu."]),
        ("Licht nicht vergessen, auf dem Rückweg wird's dunkel.",
         ["Danke für die Erinnerung!", "Akku ist geladen 👍"]),
        ("Ich habe einen Platten in der Garage entdeckt. Hat jemand einen 28er-Schlauch übrig?",
         ["Ich bring dir einen mit.", "Ich hab immer zwei dabei, kein Problem."]),
    ],
    "rolle": [
        ("Rollen stehen, Lüfter auch. Wer bringt die Musik mit?",
         ["Ich hab eine neue Playlist 😄", "Bitte nicht wieder Schlager.",
          "Handtücher nicht vergessen, letztes Mal war es eine Sauna."]),
        ("Ich hab noch eine freie Rolle im Vereinsheim stehen, falls jemand keine eigene hat.",
         ["Ich nehme sie, danke!", "Super, dann muss ich meine nicht schleppen."]),
    ],
    "lauf": [
        ("Die Bahn ist heute bis 20 Uhr frei, danach kommt die Leichtathletik.",
         ["Dann reicht's genau.", "Wir starten pünktlich, versprochen."]),
        ("Treffpunkt heute am {ort}, wir laufen die Runde am Bach entlang.",
         ["Wie lang wird's ungefähr?", "Bin dabei!", "Ich nehme die Abkürzung, falls ich nicht mitkomme 😄"]),
    ],
    "lauf-winter": [
        ("Stirnlampe nicht vergessen, im Wald ist es um sechs schon dunkel.",
         ["Hab sie schon eingepackt.", "Gibt es die Warnwesten noch im Vereinsheim?", "Danke!"]),
        ("Vorsicht, am Bach ist es heute glatt. Wir bleiben lieber auf dem Hauptweg.",
         ["Gute Idee.", "Spikes wären heute was 😅"]),
    ],
    "athletik": [
        ("Matten liegen bereit. Bitte nach dem Training wieder ins Regal legen.",
         ["Machen wir!", "Klar."]),
        ("Heute mal mit Theraband, wer eins hat, bringt es mit.",
         ["Ich hab zwei, kann eins verleihen.", "Gibt es noch welche im Schrank?"]),
    ],
    "triathlon": [
        ("Wechselzone bauen wir am Parkplatz auf. Bitte Radschuhe und Laufschuhe getrennt mitbringen.",
         ["Brauchen wir die Startnummernbänder?", "Bin dabei!", "Ich bringe die Zeitnahme-Uhr mit."]),
    ],
    "wettkampf": [
        ("Heute volle Besetzung, bitte mit Neo und Wettkampfrad kommen.",
         ["Wird gemacht!", "Ich hab die Scheibe noch nicht drauf, reicht das normale Laufrad?"]),
    ],
    "langlauf": [
        ("Rollski bitte vorher prüfen, die Bremsen der Vereinsski sind teilweise abgefahren.",
         ["Ich schau sie mir vorher an.", "Ich nehme meine eigenen mit."]),
    ],
    "loipe": [
        ("Loipe ist frisch gespurt, Bedingungen sind top! ❄️",
         ["Wunderbar, bin um neun am Parkplatz.", "Klassisch oder Skating?", "Endlich!",
          "Ich wachse heute Abend noch."]),
        ("Am Parkplatz ist wenig Platz, bitte Fahrgemeinschaften bilden.",
         ["Ich hab noch zwei Plätze ab dem Marktplatz.", "Ich fahre mit dir, wenn ich darf!"]),
    ],
}

# Nach dem Training, für alle Gruppen
AFTER = [
    ("Danke für heute, hat richtig Spaß gemacht!",
     ["Fand ich auch, bis nächste Woche!", "Meine Beine sehen das anders 😅", "Gerne!",
      "War eine starke Einheit."]),
    ("Hat jemand eine Trinkflasche liegen lassen? Steht jetzt bei mir im Auto.",
     ["Ich glaub, die gehört {name}.", "Meine! Danke 🙏"]),
    ("Starke Truppe heute, {n} Leute! 💪", ["Gern wieder so!", "Hat Spaß gemacht.", "👏"]),
]

AFTER_BY_GROUP = {
    "schwimmen": [
        ("Wer hat die Zeiten von heute notiert? Ich hatte meine Uhr vergessen.",
         ["Ich schick sie dir.", "Hundert in 1:38 im Schnitt, wenn ich mich richtig erinnere."]),
    ],
    "rad": [
        ("{km} km, gut 600 Höhenmeter und kein Platten. Danke fürs Ziehen!",
         ["Schöne Runde!", "Der Kaffeestopp war die beste Idee des Tages.", "Nächste Woche wieder?"]),
    ],
    "lauf": [
        ("Hier noch die Splits für alle, die gefragt haben: Schnitt bei 4:12 pro Kilometer. Gut gemacht!",
         ["Danke!", "Ich war bei 4:30, aber zufrieden 🙂", "Nächstes Mal knacke ich die 4:20."]),
    ],
    "loipe": [
        ("Was für ein Wintertag! Sonne, Pulverschnee und kaum Leute auf der Loipe.",
         ["Traumhaft war's!", "Bitte öfter so ☀️", "Meine Arme spüre ich jetzt schon."]),
    ],
}

CANCEL_REPLIES = ["Schade, danke für die Info!", "Dann laufe ich allein eine Runde.", "Alles klar.",
                  "Danke fürs Bescheidsagen."]

# Allgemeine Gespräche je Gruppe (Saison, Eröffnung, Antworten)
CHATTER = {
    "schwimmen": [
        (None, "Hat jemand am Mittwoch eine Schwimmbrille gefunden? Blau, getönt, lag wohl auf Bahn 4.",
         ["Liegt im Fundkasten an der Kasse, hab sie abgegeben.", "Ich hab nichts gesehen, sorry.",
          "Frag mal den Bademeister."]),
        (None, "Tipp für alle, die mit der Atmung zu beiden Seiten kämpfen: beim Einschwimmen 200 m mit Dreierzug, "
               "dann wird es leichter.",
         ["Danke, probiere ich am Mittwoch!", "Bei mir klappt links einfach nicht 🙈",
          "Genau das hat mir letzten Winter am meisten gebracht."]),
        (None, "Wer hat Lust, nächste Woche die Zeit über 400 m zu nehmen? Würde gern wissen, wo ich stehe.",
         ["Ich mach mit, dann haben wir einen Vergleich.", "Gern, aber bitte nicht direkt nach dem Einschwimmen 😅",
          "Ich stoppe für euch."]),
        (None, "Hat jemand Erfahrung mit Schwimmuhren? Meine zählt beim Brustschwimmen dauernd falsch.",
         ["Beim Kraulen klappt es bei mir, bei Brust auch nicht.", "Ich drücke nach jeder Serie auf Runde.",
          "Ich zähle immer noch im Kopf 🙂"]),
        (None, "Erinnerung: Bitte nach dem Training die Leinen wieder aufrollen, das Bad hat sich beschwert.",
         ["Klar, machen wir.", "Ich bleibe heute länger und helfe mit.", "👍"]),
        (None, "Wer von euch schwimmt die 1.500 m unter 30 Minuten? Ich suche jemanden für den Wasserschatten.",
         ["Knapp drüber, aber wir können's versuchen.", "Komm Mittwoch auf Bahn 4, da sind alle in dem Tempo.",
          "Ich hänge mich hinten dran, wenn ich darf."]),
        (None, "Heute war die Bahn ganz schön voll. Können wir uns nächstes Mal nach Tempo aufteilen?",
         ["Gute Idee: Bahn 3 locker, Bahn 4 schnell.", "Ich sag vorher durch, wer wohin geht.",
          "Gern, ich war ständig im Weg 🙈"]),
        (None, "Ich hab noch einen Neoprenanzug in Größe M abzugeben, zwei Saisons alt, ohne Risse.",
         ["Was willst du dafür haben?", "Schick mal ein Foto, bitte!", "Ist das der mit den dünnen Armen?"]),
        ("winter", "Draußen minus drei Grad, drinnen 28 Grad Wasser. Ich weiß, wo ich heute Abend bin 😄",
         ["Bis später!", "Föhn nicht vergessen, sonst frieren die Haare auf dem Heimweg.", "Bin dabei!"]),
        ("winter", "Freitag früh ist das Becken ab halb sieben für uns frei. Kaffee gibt's danach beim Bäcker.",
         ["Wecker steht 😴", "Ich bin dabei!", "Danach direkt ins Büro, perfekt."]),
        ("sommer", "Das Freibad hat ab Samstag wieder die 50-m-Bahn abgetrennt, ab 6:30 Uhr.",
         ["Klingt traumhaft, bin Dienstag da.", "Ist die Bahn auch am Wochenende frei?", "Danke für die Info!"]),
        (None, "Kann jemand Ohrstöpsel empfehlen? Ich hab ständig Wasser im Ohr.",
         ["Die aus Silikon zum Kneten, gibt's in der Apotheke.", "Ich schwöre auf eine Badekappe über den Ohren."]),
        (None, "Kurze Umfrage unter uns: Lieber mehr Technik oder mehr Kilometer im Winter?",
         ["Technik, eindeutig.", "Beides, aber Technik zuerst 😄", "Kilometer, ich will an Ausdauer arbeiten."]),
    ],
    "freiwasser": [
        ("freiwasser", "Der See hatte heute früh schon 19 Grad. Die Saison kann kommen!",
         ["Endlich!", "Samstag bin ich dabei.", "Ich teste meinen neuen Neo."]),
        ("freiwasser", "Bitte nie allein im See schwimmen, auch nicht kurz. Lieber hier fragen, wer mitkommt.",
         ["Ganz wichtig, danke!", "Ich bin fast jeden Abend gegen sieben dort, schreibt einfach."]),
        ("freiwasser", "Hat jemand eine Boje mit Stauraum? Ich würde gern meinen Schlüssel mitnehmen.",
         ["Ja, die mit dem Trockenbeutel. Gibt's im Sportgeschäft am Markt.", "Ich leg meinen immer ins Auto."]),
        ("freiwasser", "Am Nordufer sind wieder Algen, wir schwimmen lieber Richtung Badestelle.",
         ["Danke für die Warnung!", "Gut zu wissen."]),
    ],
    "rad": [
        (None, "Kann jemand eine gute Werkstatt für eine Schaltungseinstellung empfehlen?",
         ["Die kleine Werkstatt am Bahnhof, schnell und fair.", "Ich mach das gern nach dem Training bei dir."]),
        (None, "Wer fährt Sonntag die lange Runde? Ich würde gern mal über 100 km.",
         ["Ich! Dann aber mit Kuchenpause.", "Bin dabei, wenn wir um acht starten.", "Ich fahre bis zur Hälfte mit."]),
        (None, "Achtung, auf der Strecke am Kamm wird gerade die Straße gemacht. Umleitung über das Tal.",
         ["Danke für den Hinweis!", "Die Umleitung ist sogar schöner 😄", "Wie lange noch?"]),
        ("sommer", "Wetter für Sonntag sieht super aus. Sonnencreme und zwei Flaschen einpacken!",
         ["Ich freu mich!", "Wo füllen wir unterwegs auf?", "Am Friedhof gibt's einen Wasserhahn."]),
        ("winter", "Wer fährt eigentlich im Winter draußen? Ich suche jemanden für die Gravelrunden.",
         ["Ich, sonntags um zehn am Stadtwald.", "Nur wenn es trocken ist 😅", "Komm einfach dazu!"]),
        ("winter", "Ich biete wieder Schrauberabende im Vereinsheim an: Kette, Bremsen, Schaltung. Donnerstag nach "
                   "dem Rollentraining.",
         ["Super, meine Bremsen schleifen.", "Ich bring Kuchen mit 🙂", "Danke dir!"]),
        (None, "Bitte denkt in der Gruppe an Handzeichen bei Schlaglöchern, letzte Woche war es knapp.",
         ["Ja, ganz wichtig.", "Und laut „Auto“ rufen von hinten.", "👍"]),
        (None, "Hat jemand Erfahrung mit Tubeless? Lohnt sich das für die Trainingsräder?",
         ["Bei mir seit zwei Jahren, kein Platten mehr.", "Im Winter nervt die Milch, aber sonst top."]),
    ],
    "lauf": [
        (None, "Hat jemand Lust auf einen langen Lauf am Sonntag? So 20 bis 25 km, ganz entspannt.",
         ["Bin dabei, 9 Uhr am Stadtwald?", "Ich laufe die ersten 15 mit.", "Gern, mein Plan sagt eh 22 km."]),
        (None, "Meine Laufschuhe sind durch. Was lauft ihr gerade?",
         ["Ich wechsle zwischen einem Dämpfungsschuh und einem leichten für Intervalle.",
          "Geh mal in den Laufladen am Markt, die lassen dich probelaufen.",
          "Immer noch dasselbe Modell seit Jahren."]),
        (None, "Die Bahn ist nächste Woche wegen eines Schulsportfestes gesperrt, wir laufen im Stadtwald.",
         ["Danke für die Info!", "Dann Treffpunkt am Parkplatz?"]),
        ("sommer", "Bei der Hitze lieber früh laufen. Wer ist Samstag um sieben dabei?",
         ["Ich!", "Sieben ist hart, aber okay 😅", "Bin dabei, danach Bäcker?"]),
        ("winter", "Wer läuft die Crosslauf-Serie mit? Ist super als Wintertraining.",
         ["Ich, wie jedes Jahr.", "Ist das auch was für Anfänger?", "Klar, da laufen alle Tempos mit."]),
        (None, "Ich hab seit zwei Wochen Probleme mit der Achillessehne. Hat jemand eine gute Physiopraxis?",
         ["Die Praxis neben dem Hallenbad, sehr empfehlenswert.", "Gute Besserung! Lieber früh pausieren.",
          "Exzentrische Wadenübungen haben mir geholfen."]),
        (None, "Lauf-ABC gibt's ab jetzt vor jedem Dienstagstraining, zehn Minuten. Keine Ausreden 😄",
         ["Gute Idee!", "Endlich lerne ich Kniehebelauf richtig.", "Okay, okay."]),
    ],
    "triathlon": [
        (None, "Wer hat Lust auf eine gemeinsame Saisonplanung? Würde gern wissen, wer wo startet.",
         ["Ich trag mich im Thema ein.", "Gute Idee, dann können wir zusammen fahren.", "Bin dabei!"]),
        (None, "Was esst ihr während der Mitteldistanz? Ich vertrage die Gels nicht so gut.",
         ["Ich nehme Riegel auf dem Rad und Gels nur beim Laufen.", "Unbedingt im Training testen!",
          "Selbstgemachte Reiskuchen, funktioniert super."]),
        (None, "Hat jemand ein Zeitfahrrad zum Probefahren? Bin unsicher, ob sich das lohnt.",
         ["Kannst meins am Samstag mal fahren.", "Für die Sprintdistanz lohnt es sich kaum.",
          "Erst Bikefitting, dann entscheiden."]),
        ("sommer", "Wechseltraining war super heute. Ich bin zum ersten Mal mit den Schuhen am Rad aufgesprungen!",
         ["Stark!", "Und keiner ist umgefallen 😄", "Beim Wettkampf klappt's dann auch."]),
        ("winter", "Wintertraining: Wer hat Lust auf einen Lauf-Schwimm-Tag im Hallenbad? Erst Stadtwald, dann Becken.",
         ["Klingt super!", "Bin dabei, gern samstags.", "Nur mit Sauna danach 🙂"]),
        (None, "Die Startnummernbänder aus dem Vereinsshop sind wieder da, fünf Euro das Stück.",
         ["Ich nehme zwei.", "Super, meins ist ausgeleiert."]),
    ],
    "wettkampf": [
        (None, "Teambesprechung: Bitte gebt bis Sonntag Bescheid, bei welchen Ligarennen ihr könnt.",
         ["Kann an allen außer im August.", "Beim 2. Rennen bin ich im Urlaub, sonst alles.", "Alle!"]),
        (None, "Neue Teamanzüge sind bestellt. Größen bitte bis Freitag an mich.",
         ["M, wie immer.", "Fällt der klein aus?", "Danke fürs Kümmern!"]),
        (None, "Kleine Erinnerung an die Regeln: Windschattenfahren ist in der Liga erlaubt, aber nur auf der "
               "eigenen Seite. Bitte vorher die Ausschreibung lesen.",
         ["Danke!", "Gut zu wissen, beim letzten Mal war das anders."]),
        ("winter", "Saisonpause ist vorbei: Ab Januar wieder Mittwoch Tempotraining.",
         ["Endlich!", "Ich bin dabei.", "Mein Winterspeck nicht 😄"]),
    ],
    "langlauf": [
        ("loipe", "Laut Webcam liegen am Höhenzug 20 cm Neuschnee!",
         ["Samstag wird gut!", "Ich nehm mir Freitag frei 😄", "Endlich!"]),
        ("loipe", "Wer kann mir beim Wachsen helfen? Ich bekomme den Steigwachs nie richtig hin.",
         ["Komm Mittwoch vor der Gymnastik vorbei.", "Ich zeig's dir am Parkplatz vor der Runde."]),
        ("herbst", "Rollski-Saison läuft. Wer braucht Vereinsrollski, bitte bei mir melden.",
         ["Ich bräuchte welche, Schuhgröße 42.", "Danke!", "Sind die Bremsen schon dran?"]),
        (None, "Hat jemand Interesse an einer gemeinsamen Fahrt zum Skimarathon? Ich würde einen Kleinbus mieten.",
         ["Ja, bin dabei!", "Wie teuer wird's pro Person?", "Klingt super."]),
        ("loipe", "Leider zu warm, Loipe ist matschig. Nächste Woche soll es kälter werden.",
         ["Schade!", "Dann laufen wir eben.", "Daumen drücken ❄️"]),
    ],
    "athletik": [
        (None, "Wer kann diese Woche nicht zum Athletiktraining? Ich stelle euch ein Programm für zu Hause zusammen.",
         ["Ich, Dienstreise 😕", "Gern, danke!", "Bitte mit Video!"]),
        (None, "Nach dem Training gestern habe ich Muskelkater an Stellen, von denen ich nichts wusste.",
         ["Willkommen im Club 😄", "Das sind die Seitstütze.", "Gut so!"]),
        (None, "Neue Kettlebells sind da: 8, 12 und 16 kg. Bitte nach dem Training zurückstellen.",
         ["Super!", "Endlich nicht mehr anstehen."]),
    ],
    "alle": [
        (None, "Hat jemand Lust, nach dem Training noch auf ein Getränk ins Vereinsheim zu kommen?",
         ["Gern, ich komme nach dem Schwimmen.", "Heute nicht, aber nächste Woche!", "Bin dabei 🍻"]),
        (None, "Ich habe am Parkplatz einen Schlüsselbund gefunden, mit rotem Anhänger. Liegt jetzt im Vereinsheim.",
         ["Puh, meiner! Danke!", "Danke fürs Aufheben."]),
        (None, "Kennt jemand eine gute Sportmedizinerin für einen Leistungstest?",
         ["Die Praxis am Klinikum macht Laktattests.", "Ich war im Sportinstitut, sehr gut."]),
        ("sommer", "Wer hat Fotos vom Wochenende? Wir würden gern ein paar für die Webseite nehmen.",
         ["Ich schick dir welche.", "Ich hab ein Video vom Zieleinlauf!"]),
        (12, "Frohe Weihnachten euch allen und danke für ein tolles Vereinsjahr! 🎄",
         ["Euch auch!", "Frohe Feiertage!", "Danke an alle, die das möglich machen."]),
        (1, "Frohes neues Jahr! Auf eine verletzungsfreie Saison 🎉",
         ["Gesundes neues Jahr!", "Prost!", "Auf viele Kilometer!"]),
    ],
}

# Ankündigungen von Vorstand und Verantwortlichen
NOTICES = {
    "alle": [
        (None, "Das Vereinsheim ist am Samstag wegen einer privaten Feier ab 14 Uhr belegt.", ["Danke für die Info!"]),
        (None, "Bitte denkt daran, Änderungen an Anschrift oder Bankverbindung zu melden. Der Beitragseinzug ist "
               "Mitte des Monats.", ["Danke!", "Erledigt."]),
        ("orga", "Wir suchen noch Helferinnen und Helfer für den Volkstriathlon. Meldet euch bei der "
                 "Wettkampforganisation oder direkt bei mir.", ["Ich helfe gern!", "Bin wie letztes Jahr dabei.",
                                                                 "Welche Schichten gibt es?"]),
        (None, "Neue Vereinsshirts sind da! Abholen könnt ihr sie mittwochs nach dem Schwimmen.",
         ["Juhu!", "Ich hole meins nächste Woche.", "Die Farbe ist super geworden."]),
        (None, "Der Schlüssel für den Kraftraum liegt ab sofort in der Box am Eingang. Den Code bekommt ihr bei den "
               "Trainerinnen und Trainern.", ["Danke!", "Praktisch!"]),
        ("winter", "Die Hallenzeiten für den Winter hängen im Vereinsheim aus und stehen im Kalender.",
         ["Danke!", "Super, Freitag früh ist wieder dabei!"]),
    ],
    "vorstand": [
        (None, "Protokoll der letzten Sitzung liegt im Ordner. Anmerkungen bitte bis Freitag.", ["Danke!", "Gelesen."]),
        (None, "Die Hallenmiete steigt ab Januar. Wir sollten über die Beiträge sprechen.",
         ["Setzen wir auf die nächste Sitzung.", "Ich rechne mal durch, was das ausmacht."]),
        (None, "Die Stadt hat den Zuschuss für das Nachwuchstraining bewilligt 🎉", ["Super Nachricht!", "Klasse!"]),
        (None, "Wer übernimmt die Ehrungen auf der Mitgliederversammlung?", ["Mache ich gern.", "Ich helfe mit."]),
        (None, "Die Versicherung möchte eine aktuelle Mitgliederzahl. Kann jemand die Zahl aus der Verwaltung ziehen?",
         ["Mache ich morgen.", "Ich schicke sie dir."]),
    ],
    "trainer": [
        (None, "Bitte tragt eure Übungsstunden für das Quartal bis Monatsende ein.", ["Erledigt.", "Mache ich heute."]),
        (None, "Ich bin nächste Woche im Urlaub. Kann jemand am Dienstag das Bahntraining übernehmen?",
         ["Mache ich.", "Ich kann Dienstag leider nicht."]),
        (None, "Erste-Hilfe-Auffrischung ist am Samstag im Vereinsheim, wer braucht sie noch für die Lizenz?",
         ["Ich, danke!", "Meine läuft nächstes Jahr ab, ich komme mit."]),
        (None, "Neue Stoppuhren und Hütchen sind bestellt.", ["Super!", "Endlich 😄"]),
        (None, "Wie gehen wir mit den vielen Schnupperanfragen um? Vorschlag: zweimal pro Monat ein Einsteigertermin.",
         ["Gute Idee.", "Ich übernehme den ersten.", "Dann schreiben wir das auch auf die Webseite."]),
    ],
    "kasse": [
        (None, "Die Rechnung für die Hallenmiete ist da, ich überweise diese Woche.", ["Danke!", "👍"]),
        (None, "Kann jemand die Belege vom Sommerfest einscannen und hochladen?", ["Mache ich am Wochenende."]),
        (None, "Kontostand passt, wir liegen im Plan.", ["Sehr gut!", "Danke für den Überblick."]),
    ],
    "orga": [
        ("orga", "Die Genehmigung vom Landratsamt für die Radstrecke ist da!", ["Juhu!", "Klasse, ein Punkt weniger."]),
        ("orga", "Wir brauchen noch zehn Streckenposten für die Laufrunde.", ["Ich frage bei den Läufern.",
                                                                            "Zwei Nachbarn helfen auch mit."]),
        ("orga", "Die Startnummern sind bestellt, Lieferung Anfang Juni.", ["Super.", "Mit Chip oder ohne?"]),
        ("orga", "Die Wasserwacht hat für den Schwimmstart zugesagt.", ["Sehr gut!", "Danke fürs Nachhaken."]),
        ("orga", "Zeitnahme ist gebucht, gleicher Anbieter wie letztes Jahr.", ["Prima.", "Die waren super."]),
    ],
    "presse": [
        (None, "Der Bericht vom Wochenende ist fertig. Schaut bitte drüber, bevor ich ihn an die Zeitung schicke.",
         ["Liest sich gut!", "Kleiner Tippfehler im zweiten Absatz, sonst top."]),
        (None, "Wer hat gute Fotos vom Lauf? Gern in voller Auflösung.", ["Ich lade welche hoch.",
                                                                       "Hab einige vom Zieleinlauf."]),
        (None, "Unser Beitrag zum Volkstriathlon hatte über 300 Likes 🎉", ["Wahnsinn!", "Weiter so!"]),
    ],
}

# Wettkämpfe in den Kanälen der beteiligten Gruppen
COMP_BEFORE = [
    ("{wettkampf} am {datum}: Wer startet? Dann können wir Fahrgemeinschaften bilden.",
     ["Ich bin gemeldet!", "Ich fahre und habe noch zwei Plätze frei.", "Ich komme zum Anfeuern 📣",
      "Diesmal nicht, aber viel Erfolg!"]),
    ("Kurze Erinnerung: Am Sonntag ist Meldeschluss – {wettkampf} am {datum}.",
     ["Danke, hätte ich fast vergessen!", "Schon gemeldet 👍"]),
    ("{wettkampf}: Weiß jemand die Startzeiten? Ich finde den Zeitplan nicht.",
     ["Steht beim Veranstalter unter Zeitplan.", "Start ist um {zeit} Uhr, Startunterlagen ab eineinhalb Stunden "
                                                  "vorher."]),
]
COMP_AFTER = [
    ("{wettkampf}: Glückwunsch an alle, die gestartet sind! Was für ein Tag 💪",
     ["Danke! Die Beine sind Pudding.", "{name} mit neuer Bestzeit, stark!", "Super organisiert, nächstes Jahr wieder.",
      "Danke fürs Anfeuern an der Strecke!"]),
    ("Die Ergebnisliste ist online ({wettkampf}). Wir hatten {n} Leute im Ziel!",
     ["Klasse!", "Und zwei Altersklassensiege 🥇", "Nächstes Jahr mit noch mehr Leuten!"]),
]
LEAGUE_BEFORE = [
    ("Aufstellung steht – {wettkampf}: {namen}. Ersatz ist {name}.",
     ["Bin bereit!", "Danke fürs Vertrauen!", "Wann fahren wir los?"]),
]
LEAGUE_AFTER = [
    ("{wettkampf}: Platz {platz} in der Teamwertung! Danke an alle, die gestartet sind und an der Strecke "
     "standen.",
     ["Mega Teamleistung!", "Nächstes Mal greifen wir oben an 😄", "Die Wechselzone war heute unser Freund."]),
]
# Termin-Chat eines Wettkampfs (nur, wer zugesagt hat)
COMP_CHAT = ["Startunterlagen gibt es ab 7 Uhr im Zelt neben der Wechselzone.",
             "Ich bin um halb acht am Parkplatz, wer will, kann sein Rad bei mir abstellen.",
             "Denkt an den Startpass!", "Wechselzone schließt eine halbe Stunde vor dem Start.",
             "Wir treffen uns nach dem Zieleinlauf am Vereinszelt.", "Hat jemand Sicherheitsnadeln?",
             "Wetter soll trocken bleiben 🤞", "Ich bring Kuchen fürs Zelt mit."]

# Fahrt-Chats zu Wettkämpfen
RIDE_CHAT = ["Ich hole euch um {zeit} Uhr am Parkplatz ab.", "Passt, ich bin pünktlich.",
             "Passt der Radträger für drei Räder?", "Ich habe Platz für ein Rad im Kofferraum.",
             "Wir halten auf dem Rückweg kurz an der Raststätte, okay?", "Danke fürs Mitnehmen!"]

# Zusagen mit Kommentar (höchstens 140 Zeichen)
COMMIT_COMMENTS = ["Komme etwas später", "Bin nur die erste Stunde da", "Bringe eine Freundin zum Schnuppern mit",
                   "Mit dem Rad, falls jemand mitfahren will", "Leicht erkältet, mache locker mit"]

# Direktnachrichten zwischen zwei Mitgliedern (abwechselnd)
DMS = [
    ["Fährst du Sonntag mit zur Ausfahrt?", "Ja, wollte um halb neun los. Soll ich dich abholen?",
     "Das wäre super, danke!", "Dann bis Sonntag 👋"],
    ["Kannst du mir deinen Plan für den Halbmarathon schicken?", "Klar, schicke ich dir heute Abend.", "Danke dir!"],
    ["Hast du noch meine Pumpe?", "Oh, ja! Ich bringe sie Mittwoch mit.", "Kein Stress 🙂"],
    ["Kommst du zur Mitgliederversammlung?", "Ich versuche es, muss aber früher gehen.", "Dann sitzen wir hinten 😄"],
    ["Lust auf eine lockere Runde morgen früh?", "Gern, sieben Uhr am Stadtwald?", "Passt, bis morgen!"],
    ["Wie war dein Wettkampf?", "Hart, aber gut! Beim Laufen hat die Wade gezogen, sonst lief es.",
     "Glückwunsch! Erzähl mal beim Training."],
    ["Kannst du mir deine Neoprenhaube leihen? Meine ist gerissen.", "Klar, liegt im Auto. Bring ich Samstag mit.",
     "Du bist die Beste!", "Gern 😊"],
    ["Ich hab gesehen, du suchst noch Leute für die Fahrt zum Skimarathon?", "Ja! Abfahrt sechs Uhr, schaffst du das?",
     "Wird hart, aber ja 😅"],
    ["Danke noch mal fürs Ziehen gestern, allein hätte ich das nicht geschafft.", "Gern! Nächste Woche ziehst du 😄"],
    ["Kannst du mir die Telefonnummer vom Physio schicken?", "Mache ich gleich.", "Danke!",
     "Gute Besserung übrigens!"],
]

# Themen: Gruppe, Betreff, Monat und Tag des Beginns (jährlich), Zeilen (Person, Text); Person 0 ist verantwortlich
TOPICS = [
    ("triathlon", "Startplätze und Meldungen {jahr}", (1, 10), [
        (0, "Hier sammeln wir, wer wo startet. Schreibt einfach Wettkampf und Distanz rein."),
        (1, "Citytriathlon, Sprint. Den Volkstriathlon sowieso 😄"),
        (2, "Mitteldistanz am See, mein Saisonhöhepunkt."),
        (3, "Ich überlege noch zwischen olympischer Distanz und Sprint beim Citytriathlon."),
        (1, "Nimm die olympische, die Radstrecke ist flach!"),
        (4, "Seeüberquerung und Stadtlauf, Triathlon pausiere ich dieses Jahr."),
        (0, "Danke! Ich trage alles in die Übersicht ein und plane die Fahrgemeinschaften."),
    ]),
    ("triathlon", "Neoprenanzüge: leihen, kaufen, flicken", (4, 3), [
        (0, "Der Verein hat vier Leihanzüge (S, M, L, XL). Wer einen braucht, meldet sich hier."),
        (1, "Ich bräuchte M für den Volkstriathlon."),
        (2, "Hat jemand Erfahrung mit Neoprenkleber? Ich hab einen kleinen Riss am Knie."),
        (3, "Funktioniert gut, aber über Nacht trocknen lassen."),
        (0, "M ist reserviert, hol ihn dir am Mittwoch ab."),
    ]),
    ("rad", "Strecken für die Sonntagsausfahrt", (3, 5), [
        (0, "Sammelt hier eure Lieblingsstrecken, gern mit Länge und Höhenmetern."),
        (1, "Flussrunde: 85 km, kaum Höhenmeter, perfekt für den Saisonstart."),
        (2, "Kammrunde: 70 km, gut 900 Höhenmeter, Kaffee oben im Ausflugslokal."),
        (3, "Die Weinbergrunde, 95 km, aber erst ab Mai, vorher ist es dort zu voll mit Wanderern."),
        (0, "Super, ich stelle daraus einen Plan für die nächsten Wochen zusammen."),
    ]),
    ("rad", "Materialbörse", (2, 1), [
        (1, "Biete: Rollentrainer, wenig benutzt, gegen Kuchenspende 😄"),
        (2, "Suche: Rennradschuhe Größe 43."),
        (3, "Ich hab welche in 43, ziemlich abgefahren, aber noch gut."),
        (2, "Perfekt, bring sie gern Dienstag mit!"),
    ]),
    ("lauf", "Laufstrecken mit Licht im Winter", (11, 2), [
        (0, "Welche Strecken sind im Winter beleuchtet? Ich sammle für eine Übersicht."),
        (1, "Der Radweg am Fluss ist bis zur Brücke beleuchtet, gut 4 km."),
        (2, "Im Stadtpark brennen die Laternen bis 22 Uhr."),
        (3, "Die Bahn hat dienstags und donnerstags Flutlicht bis 20 Uhr."),
        (0, "Danke! Ich hänge die Übersicht ins Vereinsheim."),
    ]),
    ("lauf", "Laufschuhe und Ausrüstung", (5, 12), [
        (1, "Welche Laufuhr könnt ihr empfehlen? Meine alte gibt den Geist auf."),
        (2, "Hauptsache, die Akkulaufzeit reicht für den Marathon."),
        (3, "Ich hab seit zwei Jahren dieselbe, alles gut. Wichtig ist ein guter Brustgurt."),
        (1, "Danke, ich schau mich mal um."),
    ]),
    ("langlauf", "Loipenbericht", (12, 1), [
        (0, "Hier posten wir, wie es auf der Loipe aussieht. Bitte mit Datum und Strecke."),
        (1, "Heute große Runde gespurt, Pulverschnee, nur am Waldrand etwas eisig."),
        (2, "Skating-Spur ist frisch gewalzt, klassisch eher ausgefahren."),
        (3, "Parkplatz um zehn schon voll, lieber früh kommen."),
        (0, "Danke euch, sehr hilfreich!"),
    ]),
    ("langlauf", "Wachs und Ausrüstung", (11, 15), [
        (0, "Wachsabend am Mittwoch im Vereinsheim, Wachse und Bügeleisen sind da."),
        (1, "Super, ich bringe meine klassischen Ski mit."),
        (2, "Kann man da auch Ski ausleihen?"),
        (0, "Ja, wir haben sechs Paar in verschiedenen Längen."),
    ]),
    ("athletik", "Übungen für zu Hause", (1, 20), [
        (0, "Für alle, die mal nicht kommen können: Seitstütz, Brücke, Ausfallschritte, je 3 × 45 Sekunden."),
        (1, "Danke! Mache ich im Büro in der Mittagspause 😄"),
        (2, "Kannst du ein Video dazu machen?"),
        (0, "Mache ich nächste Woche."),
    ]),
    ("vorstand", "Mitgliederversammlung {jahr}", (1, 15), [
        (0, "Termin steht: dritter Freitag im März. Tagesordnung bitte bis Ende Januar ergänzen."),
        (1, "Kassenbericht übernehme ich wie immer."),
        (2, "Wir brauchen dieses Jahr Wahlen für zwei Beisitzer."),
        (3, "Ich frage zwei Leute aus dem Laufbereich, ob sie Lust haben."),
        (0, "Einladung geht Ende Februar raus."),
    ]),
    ("vorstand", "Haushalt {jahr}", (11, 20), [
        (0, "Entwurf für den Haushalt liegt im Ordner. Größter Posten bleibt die Hallenmiete."),
        (1, "Können wir die Rücklage für neue Leihneos einplanen?"),
        (2, "Ich bin dafür, die Schwimmbahnen sind uns wichtiger als neue Shirts."),
        (0, "Ich nehme beides auf, wir stimmen in der Sitzung ab."),
    ]),
    ("orga", "Volkstriathlon {jahr}: Helferplan", (2, 10), [
        (0, "Der Helferplan steht im Ordner. Wir brauchen rund 60 Leute über den Tag verteilt."),
        (1, "Ich übernehme wieder die Wechselzone."),
        (2, "Verpflegung am Lauf mache ich mit meiner Familie."),
        (3, "Ich kann morgens beim Aufbau helfen, ab Mittag bin ich weg."),
        (0, "Danke! Noch offen: Streckenposten Rad und Zielverpflegung."),
        (4, "Zielverpflegung nehme ich."),
    ]),
    ("orga", "Volkstriathlon {jahr}: Genehmigungen und Sponsoren", (1, 12), [
        (0, "Antrag fürs Landratsamt ist raus. Sperrung der Kreisstraße wie im Vorjahr."),
        (1, "Bäckerei und Autohaus sind als Sponsoren wieder dabei."),
        (2, "Ich frage die Sparkasse wegen der Startnummern."),
        (0, "Super, danke!"),
    ]),
    ("trainer", "Lizenzen und Fortbildungen", (2, 20), [
        (0, "Wer hat Interesse an der Trainer-C-Ausbildung im Herbst? Der Verein übernimmt die Kosten."),
        (1, "Ich! Hab schon lange darüber nachgedacht."),
        (2, "Meine Lizenz muss nächstes Jahr verlängert werden, gibt es eine Fortbildung in der Nähe?"),
        (0, "Im Mai gibt es eine zum Thema Athletik, ich schicke dir den Link."),
    ]),
    ("presse", "Pressetexte und Fotos", (3, 1), [
        (0, "Hier sammeln wir Texte und Fotos für Zeitung, Webseite und Social Media."),
        (1, "Bitte bei Fotos immer fragen, ob die Leute einverstanden sind."),
        (2, "Ich schreibe den Bericht vom Stadtlauf."),
        (0, "Danke! Abgabe bitte bis Montag."),
    ]),
    ("alle", "Vereinskleidung: Sammelbestellung", (2, 5), [
        (0, "Die Sammelbestellung läuft bis Ende des Monats: Trisuit, Laufshirt, Radtrikot, Jacke."),
        (1, "Gibt es die Jacke auch in Damengrößen?"),
        (0, "Ja, alle Teile gibt es in Damen- und Herrenschnitt."),
        (2, "Ich hab bestellt, freu mich schon!"),
        (3, "Wann kommt die Lieferung ungefähr?"),
        (0, "Etwa acht Wochen nach Bestellschluss."),
    ]),
]

# Neuigkeiten: Schlüssel, Monat, Tag, Zielgruppe (Gruppenschlüssel oder None = Verein), Titel, Text, Kommentare
NEWS = [
    ("mv-einladung", 2, 20, None, "Einladung zur Mitgliederversammlung {jahr}",
     "Liebe Mitglieder,\n\nwir laden herzlich zur **Mitgliederversammlung** am dritten Freitag im März um 19 Uhr ins "
     "Vereinsheim ein.\n\n## Tagesordnung\n- Bericht des Vorstands\n- Kassenbericht und Entlastung\n- Wahlen\n"
     "- Anträge\n\nAnträge bitte bis zwei Wochen vorher an den Vorstand.",
     ["Ich komme!", "Gibt es wieder Brezeln? 😄"]),
    ("mv-rueckblick", 3, 25, None, "Rückblick auf die Mitgliederversammlung",
     "Danke an alle, die da waren! Der Vorstand wurde entlastet, die Beiträge bleiben stabil. Das Protokoll hängt im "
     "Vereinsheim aus.", ["Danke für die gute Vorbereitung!"]),
    ("volkstri-helfer", 5, 2, None, "Volkstriathlon am Baggersee: Helferinnen und Helfer gesucht",
     "Unser eigener Wettkampf steht an! Wir brauchen rund 60 Helferinnen und Helfer: Aufbau, Wechselzone, "
     "Streckenposten, Verpflegung und Abbau.\n\nEintragen bitte im Thema der Wettkampforganisation oder direkt bei "
     "den Verantwortlichen.", ["Bin dabei!", "Ich bringe meine Nachbarn mit."]),
    ("volkstri-rueckblick", 6, 28, None, "Rückblick Volkstriathlon",
     "Was für ein Tag: über 300 Starterinnen und Starter, Sonne und ein wunderbares Helferteam. **Danke** an alle, "
     "die mitgeholfen haben! Ergebnisse und Fotos folgen.", ["Gänsehaut beim Zieleinlauf!", "Nächstes Jahr wieder!"]),
    ("hallenzeiten", 9, 20, None, "Neue Hallenzeiten ab Oktober",
     "Ab Oktober gelten die *Winterzeiten*: Schwimmen montags, mittwochs und freitags früh, Athletik montags und "
     "donnerstags, Rollentraining donnerstags. Alles steht im Kalender.", []),
    ("loipe", 1, 8, "langlauf", "Loipe am Höhenzug ist gespurt",
     "Endlich Schnee! Das Loipentraining findet samstags um 9 Uhr statt. Treffpunkt ist der Loipenparkplatz. "
     "Vereinsski können vorher ausgeliehen werden.", ["Juhu!", "Bin dabei ❄️"]),
    ("liga-auftakt", 4, 25, "wettkampf", "Ligasaison {jahr}: Aufstellungen und Fahrten",
     "Die Ligasaison startet im Mai. Bitte tragt eure Verfügbarkeit bis Ende April ein. Fahrten organisieren wir "
     "über die Mitfahrfunktion beim jeweiligen Rennen.", ["Freu mich drauf!"]),
    ("liga-bilanz", 9, 15, "wettkampf", "Bilanz der Ligasaison {jahr}",
     "Platz 4 in der Landesliga und der Klassenerhalt in der 2. Triathlon-Bundesliga – eine starke Saison! Danke an "
     "alle Starterinnen und Starter und an alle, die an der Strecke gestanden haben.",
     ["Stark!", "Nächstes Jahr Podium!"]),
    ("kleidung", 2, 3, None, "Sammelbestellung Vereinskleidung",
     "Die Sammelbestellung läuft bis Ende Februar. Alle Teile und Größen stehen im Thema in der Gruppe „Alle "
     "Mitglieder“.", []),
    ("sommerfest", 7, 10, None, "Einladung zum Sommerfest",
     "Am dritten Samstag im Juli feiern wir am Vereinsheim: Grill, Kuchenbuffet und Staffelspiele für Groß und "
     "Klein. Kuchenspenden bitte im Kanal ankündigen.", ["Ich backe einen Zwetschgenkuchen!", "Freu mich!"]),
    ("weihnachten", 11, 25, None, "Weihnachtsfeier",
     "Die Weihnachtsfeier ist am zweiten Freitag im Dezember im Vereinsheim. Bitte zusagen, damit wir planen können.",
     ["Bin dabei!"]),
    ("jahresrueckblick", 12, 28, None, "Jahresrückblick {jahr}",
     "Ein Jahr mit vielen Kilometern: zwei Ligasaisons, der Volkstriathlon, über 40 Wettkämpfe mit "
     "Vereinsbeteiligung und viele neue Mitglieder. Danke an alle Trainerinnen und Trainer!", ["Danke euch allen!"]),
    ("freiwasser", 5, 28, "freiwasser", "Freiwassersaison startet",
     "Ab Juni schwimmen wir samstags um 8 Uhr am Baggersee. Bitte nur mit Schwimmboje und nie allein ins Wasser.",
     ["Endlich!"]),
    ("kraulkurs", 10, 5, "schwimmen", "Kraulkurs für Einsteigerinnen und Einsteiger",
     "Ab November bieten wir einen Kraulkurs an, sechs Termine montags vor dem Techniktraining. Anmeldung über die "
     "Zusage am Termin.", ["Super Angebot!", "Melde mich an."]),
]

# Umfragen: Schlüssel, Gruppe, Monat, Tag, Frage, Optionen, mehrere erlaubt
POLLS = [
    ("trikot", "alle", 1, 18, "Welches Design soll das neue Vereinstrikot bekommen?",
     ["Klassisch blau-weiß", "Neon für mehr Sichtbarkeit", "Dunkel mit farbigen Streifen"], False),
    ("trainingslager", "triathlon", 11, 8, "Wohin soll das Trainingslager im Frühjahr gehen?",
     ["Gardasee", "Schwarzwald", "Mallorca", "Lieber kein Trainingslager"], False),
    ("sonntag", "rad", 3, 12, "Wann starten wir im Sommer sonntags?", ["8 Uhr", "9 Uhr", "10 Uhr"], False),
    ("schichten", "orga", 3, 20, "Welche Schichten übernehmt ihr beim Volkstriathlon?",
     ["Aufbau (6–9 Uhr)", "Wechselzone", "Streckenposten", "Verpflegung", "Abbau"], True),
    ("kraulkurs", "schwimmen", 9, 28, "Hättet ihr Interesse an einem Kraulkurs für Einsteiger?",
     ["Ja, als Teilnehmer:in", "Ja, ich helfe mit", "Nein"], False),
    ("winterlauf", "lauf", 10, 30, "Welcher Tag passt euch für die lange Runde im Winter?",
     ["Samstag früh", "Sonntag früh", "Sonntag Nachmittag"], False),
]

# Info-Seiten und Suche des Vereins (admin_fixture)
INFO_PAGES = [
    {"id": "verein", "title": "Über den Verein",
     "body": "Wir sind ein Verein für Triathlon und Ausdauersport: Schwimmen, Radfahren, Laufen, Skilanglauf und "
             "Athletik. Training gibt es fast jeden Tag, Gäste sind zum Schnuppern willkommen.\n\n"
             "- Trainingszeiten: siehe Termine\n- Fragen: an den Vorstand oder die Trainerinnen und Trainer"},
    {"id": "hallenordnung", "title": "Hallenbad und Kraftraum",
     "body": "Im Hallenbad gelten die Regeln des Bades. Im Kraftraum bitte Handtuch unterlegen, Geräte nach dem "
             "Training zurückstellen. Das Licht macht aus, wer zuletzt geht."},
    {"id": "wettkampf", "title": "Wettkämpfe und Startpass",
     "body": "Für Ligastarts brauchst du einen gültigen Startpass. Den beantragt die Geschäftsstelle; bitte "
             "rechtzeitig melden. Startgelder für Ligarennen übernimmt der Verein."},
]
SYNONYMS = [["rad", "fahrrad", "radsport", "rennrad"], ["schwimmen", "schwimmtraining", "bahnen", "kraulen"],
            ["langlauf", "skilanglauf", "loipe", "ski"], ["athletik", "kraft", "stabi"],
            ["laufen", "lauf", "joggen"]]

ABOUT = ["Seit Jahren im Verein, am liebsten auf der Mitteldistanz.", "Läuft lieber, als dass sie schwimmt.",
         "Im Winter auf der Loipe, im Sommer am See.", "Kommt vom Schwimmen und ist beim Radfahren hängengeblieben.",
         "Mag Intervalle. Ehrlich.", "Neu dabei und schon im Ligateam-Fieber."]

RULES = """Wir gehen freundlich und respektvoll miteinander um – im Training wie in der App.

1. Keine Beleidigungen, keine Belästigung, keine Drohungen.
2. Kein Hass und keine Diskriminierung, egal gegen wen.
3. Persönliche Daten anderer (Fotos, Telefonnummern, Adressen) nur mit deren Einverständnis teilen.
4. Keine Werbung und kein Spam; die Materialbörse ist für Vereinsmitglieder gedacht.
5. Was dich stört, kannst du melden: lange drücken bzw. „⋯“ und „Melden“. Die gemeldete Person erfährt nicht, wer
   gemeldet hat.

Verstöße können zu einer Verwarnung, einer Schreibsperre oder zur Sperre des App-Zugangs führen."""
