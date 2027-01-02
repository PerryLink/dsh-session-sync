# dsh-session-sync

> अपने सेशन स्टोर को अपने नियंत्रण वाले git रिपॉज़िटरी में मिरर करें — डिवाइसों के बीच सिंक करें, टकराव होने पर दोनों पक्ष सुरक्षित रखें, और कभी कोई टर्न न खोएँ।

[简体中文](README.md) · [English](README-en.md) · [繁體中文](README-zh-TW.md) · [日本語](README-ja.md) · [한국어](README-ko.md) · [हिन्दी](README-hi.md) · [Español](README-es.md) · [Português](README-pt.md) · [Français](README-fr.md) · [Deutsch](README-de.md) · [Русский](README-ru.md)

[![npm](https://img.shields.io/npm/v/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![CI](https://img.shields.io/github/actions/workflow/status/PerryLink/dsh-session-sync/ci.yml?branch=main&label=CI&style=flat-square&labelColor=2B3245)](https://github.com/PerryLink/dsh-session-sync/actions/workflows/ci.yml) [![License](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE) [![npm downloads](https://img.shields.io/npm/dm/dsh-session-sync?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-session-sync) [![dshfind](https://dshfind.com/api/badge/PerryLink/dsh-session-sync?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-session-sync?ref=badge)

```sh
dsh plugin --profile web add dsh-session-sync
```

> सामुदायिक प्लगइन, DeepSeek से संबद्ध नहीं। मुख्य रिपॉज़िटरी: [PerryLink/dsh-session-sync](https://github.com/PerryLink/dsh-session-sync) ([Gitee मिरर](https://gitee.com/perrylink/dsh-session-sync))।

![dsh-session-sync real DSH Web UI screenshot: Plugins → Installed detail page showing Session Sync and component status 1 total · 1 running](docs/assets/dsh-session-sync-plugins-card-2026-12-13.png)

*वास्तविक DSH वेब UI स्क्रीनशॉट (2026-12-13, DSH `dsh-v0.3.0-rc.1`): Plugins → Installed विवरण पृष्ठ और चल रहे घटक की स्थिति।*

## परिचय

`dsh-session-sync` DeepSeek Harness के लिए होस्ट-साइड क्रॉस-डिवाइस सेशन सिंक प्लगइन है। यह `$DSH_HOME/sessions` को अपारदर्शी बाइट्स के रूप में एक समर्पित git worktree में मिरर करता है और बिना किसी तृतीय-पक्ष क्लाउड सेवा के आपके अपने निजी git रिमोट के साथ सिंक करता है — जिसमें कीप-बोथ फ़ॉर्क संरक्षण के साथ अपेंड-ओनली थ्री-वे मर्ज, वैकल्पिक `age` रिमोट एन्क्रिप्शन और क्रॉस-प्लेटफ़ॉर्म `cwdMap` प्रोजेक्शन शामिल है।

## त्वरित शुरुआत

1. अपने लक्ष्य प्रोफ़ाइल में प्लगइन इंस्टॉल करें:

```sh
dsh plugin --profile web add dsh-session-sync
```

2. अपने प्रोफ़ाइल पैच में प्लगइन को अपने निजी git रिमोट पर इंगित करें:

```yaml
- insert:
    - id: session-sync
      name: dsh-session-sync
      config:
        remote: git@github.com:you/your-dsh-sessions.git
```

3. प्रोफ़ाइल को पुनरारंभ करें, मिरर की स्थिति जाँचने के लिए `/sync status` चलाएँ, और तैयार होने पर `/sync pull` या `/sync push` का उपयोग करें।

## मुख्य क्षमताएँ

- **अपारदर्शी-बाइट मिररिंग**: JSONL/zstd के आंतरिक विवरण पार्स किए बिना सेशन फ़ाइलों को हूबहू कॉपी करता है, जिससे बिना किसी मॉडल-कॉल ओवरहेड के हार्नेस स्टोरेज परिवर्तनों के साथ आगे की संगतता बनी रहती है।
- **अपेंड-ओनली थ्री-वे मर्ज (Keep-Both + Fork)**: स्थानीय संस्करण को उसके मूल पथ पर रखता है और रिमोट पक्ष को सेशन-स्तरीय फ़ॉर्क नोटिस के साथ `<basename>.remote-fork-<UTC>-<device8>` के रूप में सुरक्षित रखता है — कभी भी चुपचाप ओवरराइट या फ़ोर्स-पुश नहीं करता।
- **वैकल्पिक `age` रिमोट एन्क्रिप्शन**: `backend: encrypted` सेट करने पर मिरर किए गए बाइट्स commit/push से पहले `encrypted/**/*.age` में एन्क्रिप्ट होते हैं और मर्ज से पहले स्थानीय रूप से डिक्रिप्ट होते हैं; `age` या कुंजी न मिलने पर स्पष्ट चेतावनी और प्लेनटेक्स्ट फ़ॉलबैक होता है।
- **क्रॉस-प्लेटफ़ॉर्म `cwdMap` और ऑटो मोड**: रिस्टोर करते समय Windows ↔ Linux वर्किंग-डायरेक्टरी प्रीफ़िक्स को प्रोजेक्ट करता है और वैकल्पिक पुल-ऑन-स्टार्ट, पुश-ऑन-टर्न-एंड (`ctx.sessions.flush` ड्यूरेबिलिटी बैरियर के साथ) तथा शेड्यूल किए गए आवधिक पुल का समर्थन करता है।

## यह कैसे काम करता है

![dsh-session-sync workflow: device A mirrors and pushes sessions through the confirmation gate to your private git remote; device B pulls, runs per-file three-way merge, and preserves divergent remote bytes as fork files](docs/assets/dsh-session-sync-flow-v5-light.svg)

प्रत्येक परिवर्तनकारी सिंक ऑपरेशन (`pull`, `push`, `prune --apply`) एक पुष्टिकरण गेट (`userQuestions` या `approval`, कोई उत्तरदाता न होने पर सुरक्षित रूप से विफल) से होकर गुजरता है। मिरर रिपो `repoDir` के अंदर स्वतंत्र रूप से प्रारंभ होता है और `GIT_TERMINAL_PROMPT=0` तथा सख्त टाइमआउट के साथ git चलाता है।

## कमांड, टूल और UI

| सतह | केवल-पठन | पुष्टिकरण | उद्देश्य |
|---|---|---|---|
| `/sync` (`status` / `diff` / `log`) | हाँ | नहीं | ब्रांच, रेडैक्टेड रिमोट, ahead/behind गिनती, डर्टी फ़ाइलें, फ़ॉर्क और git लॉग जाँचें |
| `/sync` (`pull` / `push` / `prune`) | नहीं | हाँ | Fetch/merge (keep-both), mirror/commit/push, या पुराने कमिट किए गए फ़ॉर्क का ड्राई-रन/प्रून |
| `sync_status` | हाँ | नहीं | मॉडल द्वारा कॉल करने योग्य मिरर स्थिति टूल |
| `sync_pull` / `sync_push` / `sync_prune` | नहीं | हाँ | मॉडल द्वारा कॉल करने योग्य पुल, पुश और फ़ॉर्क प्रूनिंग टूल |

## कॉन्फ़िगरेशन

सबसे सामान्य 8 कॉन्फ़िगरेशन कुंजियाँ नीचे सूचीबद्ध हैं। सभी 27 कुंजियों, डिफ़ॉल्ट और एन्क्रिप्शन/प्रोजेक्शन विवरण के लिए [docs/configuration.md](docs/configuration.md) देखें।

| कुंजी | डिफ़ॉल्ट | विवरण |
|---|---|---|
| `remote` | `''` | निजी git रिमोट URL (`pull`/`push` से पहले आवश्यक) |
| `backend` | `'git'` | सिंक बैकएंड: `git` (प्लेनटेक्स्ट मिरर) या `encrypted` (`age` एन्क्रिप्शन) |
| `branch` | `'main'` | लक्ष्य रिमोट ब्रांच का नाम |
| `autoPushOnTurnEnd` | `false` | प्रत्येक बंद टर्न के बाद स्वतः पुश करें |
| `pullIntervalMinutes` | `0` | मिनटों में आवधिक पुल अंतराल (`0` अक्षम करता है; अधिकतम `10080`) |
| `cwdMap` | `[]` | रिस्टोर पर क्रॉस-प्लेटफ़ॉर्म cwd प्रीफ़िक्स प्रोजेक्शन तालिका `[{from, to}]` |
| `forkRetentionDays` | `0` | कमिट किए गए फ़ॉर्क के लिए दिनों में अवधारण अवधि (`0` सभी रखता है) |
| `confirmVia` | `'auto'` | पुष्टिकरण चैनल: `auto`, `userQuestions`, या `approval` |

## सुरक्षा सीमाएँ, अनुमतियाँ और ज्ञात सीमाएँ

- **घोषित अनुमतियाँ**: `filesystem:read`, `filesystem:write`, `session-log:read`, `network:git-remote`, `subprocess:git`, `credentials:none`।
- **क्रेडेंशियल और पथ सुरक्षा**: कभी भी git या `age` कुंजियाँ संग्रहीत नहीं करता; लॉग करने या मॉडल को लौटाने से पहले रिमोट URL क्रेडेंशियल और सीक्रेट को रेडैक्ट करता है, और सख्त पथ सीमा लागू करता है (सिमलिंक और रूट एस्केप को अस्वीकार करता है)।
- **एन्क्रिप्शन दायरा**: `backend: encrypted` रिमोट पर मिरर किए गए सेशन बाइट्स को एन्क्रिप्ट करता है, जबकि git मेटाडेटा (कमिट टाइमस्टैम्प, पथ लेआउट और `encrypted/.enc-manifest.json` हैश) दृश्यमान रहता है — हमेशा एक निजी रिपॉज़िटरी का उपयोग करें।
- **पुष्टिकरण गेट**: चूँकि `/sync` टर्न के बीच चलता है जहाँ `approval` के लिए कोई खुला टर्न नहीं होता, इसलिए `userQuestions` माउंट करें (या `confirmVia: userQuestions` सेट करें), अथवा किसी टर्न के अंदर `sync_*` टूल कॉल करें।

## संगतता

<!-- automd:compat -->
DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `>=24.9.0 <25 || >=26.13.1` · प्रोटोकॉल `harness-profile` · लाइसेंस `Apache-2.0`
<!-- /automd:compat -->

<!-- automd:npm-downloads -->
> npm कुल डाउनलोड: **22,500** (2026-08-16 से 2026-12-21, [आधिकारिक API](https://api.npmjs.org/downloads/point/2026-08-16:2026-12-21/dsh-session-sync); npm आधिकारिक गणना, CI/मिरर/बॉट सहित)
<!-- /automd:npm-downloads -->

## एक्सटेंशन और उन्नत उपयोग

- **Windows ↔ Linux सिंक**: `cwdMap` के माध्यम से `C:\Users\me` को `/home/me/win` पर मैप करें ताकि रिस्टोर किए गए सेशन स्थानीय वर्कस्पेस के अंतर्गत दिखाई दें जबकि अनावश्यक फ़ॉर्क से बचने के लिए पुश पर मूल हेडर सुरक्षित रहें।
- **शेड्यूल की गई फ़ॉर्क सफ़ाई**: पुराने कमिट किए गए फ़ॉर्क फ़ाइलों को साफ़ करने के लिए `forkRetentionDays: 30` सेट करें या `/sync prune --older-than 30 --apply` चलाएँ, जबकि उनका इतिहास git में पुनर्प्राप्त करने योग्य बना रहता है।

## अक्सर पूछे जाने वाले प्रश्न

**प्रश्न: क्या दो डिवाइसों पर एक साथ किए गए संपादन किसी सेशन को ओवरराइट कर सकते हैं?**
नहीं। अपेंड-ओनली थ्री-वे मर्ज स्थानीय फ़ाइल को उसके मूल पथ पर रखता है और रिमोट संस्करण को `.remote-fork-*` के रूप में सहेजता है, और कभी भी `force-push`, `reset`, या `rebase` नहीं चलाता।

**प्रश्न: यदि `backend: encrypted` कॉन्फ़िगर होने पर `age` अनुपस्थित हो तो क्या होता है?**
प्लगइन यह दिखावा करने के बजाय कि एन्क्रिप्शन सफल रहा, एक स्पष्ट चेतावनी देता है और प्लेनटेक्स्ट git पर वापस आ जाता है। पुश करने से पहले चेतावनियों के लिए `/sync status` जाँचें।

## इकोसिस्टम और इंटरऑपरेबिलिटी

`dsh-session-sync` PerryLink DSH प्लगइन परिवार का हिस्सा है और मेमोरी, बैकअप तथा वर्कफ़्लो प्लगइन के साथ सहजता से जुड़ता है। [docs/family.md](docs/family.md) में सभी 99 प्लगइन का पूर्ण कैटलॉग देखें।

## विकास और लाइसेंस

```sh
pnpm install
pnpm run check
```

[Apache-2.0](LICENSE) के तहत लाइसेंस प्राप्त।

<!-- automd:footer -->
