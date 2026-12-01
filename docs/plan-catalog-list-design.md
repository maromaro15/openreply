<div dir="rtl">

# خطة: ديزاين القائمة المشتركة في رابط الكاتالوغ

التاريخ: 2026-12-01. الحالة: **تبنى محلياً نهار 2026-12-01 بقرارات القسم 4. الإنتاج ما تمسّش.**

الفرع: `feature/messenger`. آخر commit قبل هذا الملف: `ef7bf21`. الإنتاج على نفس الـ commit.

مول المشروع شاف 6 صور للشكل المقترح على مقاس التليفون (390 × 844): كيفاش تتحل، تبويب «في Amitec Reply»، المسودات، اختيار عدة، التدوير، تنبيه المنتوج المعاود. الصور رسم ثابت بالـ CSS الحقيقي تاع الفورم زائد القسم 5 من هذا الملف.

## 1. واش كاين اليوم

- **الأقسام:** ثلاث قوائم ورا بعضها بعنوان صغير (`.ci-grph`)، ونفس البطاقة في الثلاثة. ما كاينش على البطاقة علامة تقول واش هي.
- **البطاقة:** كاملة زر واحد يحل المحرّر. ما فيهاش «عدّل» ولا «ابعث».
- **البعث:** زر واحد «ابعث» يبعث **كل** المنتوجات الواجدة اللي تبدّلو (`use-send.ts`). ما كاينش بعث منتوج واحد، ولا اختيار عدة. السيرفر يقبل أي عدد (حتى 200 في الطلب)، يعني التبديل في الفورم برك.
- **المنتوج المعاود:**
  - نفس الاسم بالضبط: سطر صغير تحت خانة الاسم «كاين منتوج بهذا الاسم» مع «حلّوه». ما يوقّفش وما يبانش مليح.
  - نفس كود اللون في زوج منتوجات: يتقال في بطاقة البعث برك، يعني مور ما يكمّل التعمير.
- **منتوج مقبول عندو تعديل يستنى:** يتحوّل لقسم «يستناو المراجعة» ويغيب من «منتوجات البراند» (`listShared` يقدّم `waiting` على `live`).

## 2. الشكل الجديد

يخص الرابط اللي عندو رمز برك. رابط بلا رمز يبقى كيما راهو.

### 2.1 الأقسام: تبويبات

تبويبات، ماشي عناوين كبار. السبب: قسم المنتوجات الموجودة يطوال (عشرات)، والعناوين تدفن المسودات تحتو.

- ثلاث أزرار كبار، يبقاو لاصقين فوق كي تهبط القائمة. في كل واحد: العدد بالكبير، اسم القسم، ونقطة بلون القسم.
- «في Amitec Reply» أخضر، «يستناو المراجعة» برتقالي غامق، «مسودات» رمادي.
- الصفحة تتحل على «في Amitec Reply». إذا كان فارغ تتحل على المسودات.
- التبويبات تاخذ بلاصة فلتر اليوم (الكل، ناقصين، أسئلة، كاملين).
- التدوير يدوّر في الثلاثة مع بعض، وكل نتيجة عليها علامتها.

### 2.2 البطاقة

- علامة ملوّنة تحت الاسم، وخط بنفس اللون على جنب البطاقة: «موجود في Amitec Reply»، «يستنى المراجعة»، «مسودة». المسودة حاشيتها متقطّعة.
- زر واحد في كل بطاقة:

| الحالة | العلامة | الزر |
|---|---|---|
| منتوج مقبول | موجود في Amitec Reply | عدّل |
| مقبول وفيه تعديل ما تبعثش | + «فيه تعديل ما تبعثش» | ابعث |
| مقبول وتعديلو يستنى | + «تعديل يستنى المراجعة» | عدّل |
| منتوج جديد تبعث | يستنى المراجعة | عدّل |
| مسودة واجدة (اسم وصورة) | مسودة | ابعث |
| مسودة ينقصها الاسم ولا الصورة | مسودة + السبب بالأحمر | كمّل |

- الضغط على البطاقة نفسها يحل المحرّر كيما اليوم.
- زر «منتوج جديد» فوق، جنب العنوان. الزر الكبير تحت القائمة يبقى.

### 2.3 البعث

- «ابعث» في البطاقة يبعث هذاك المنتوج برك.
- «اختارو عدة» فوق القائمة: تبان دوائر الاختيار، وزر البعث يولّي «ابعث المختارين (ن)».
- بلا اختيار: «ابعث الكل (ن)» كيما اليوم.
- قاعدة وحدة: زر البعث يبعث المختارين إذا كاين اختيار، وإلا الكل.
- التقدم والنتيجة يبانو في بطاقة البعث تاع اليوم. ما نبنيوش وحدة جديدة.

### 2.4 المنتوج المعاود

- كي يكتب اسم موجود، صندوق واضح تحت الخانة: «هذا المنتوج موجود عندنا»، بطاقة المنتوج الموجود بعلامتو، «تحب تعدّلو؟»، وزوج أزرار: «إيه، عدّل الموجود» و«لا، منتوج آخر».
  - «إيه»: يحل الموجود. المسودة الجديدة تتمسح إذا ما فيها غير الاسم.
  - «لا»: ما يعاودش يسقسي على هذي البطاقة.
- المقارنة بعد تنظيف الاسم: الهمزات، التاء المربوطة، التشكيل، المسافات، الحروف الكبيرة.
- نفس الصندوق كي يكتب كود لون موجود في منتوج آخر (في شاشة اللون): «الكود 88021 موجود في «…»»، مع «حلّ هذاك المنتوج» و«كمّل هنا».
- ما يمنعش: يقدر يكمّل، خاطر زوج منتوجات بنفس الاسم ممكن يكونو صح.
- الأسامي المتقاربة برك (ماشي نفس الاسم) ما تتنبّهش.

## 3. واش يتبدّل في الكود

- `components/catalog-intake/product-list.tsx`: التبويبات، البطاقة الجديدة (زر للبطاقة وزر للفعل، ماشي `<button>` وحدة)، وضع الاختيار.
- `use-send.ts`: `start(only?: string[])`. `send-card.tsx`: الزر يقرا الاختيار.
- `product-editor.tsx` و `colour-studio.tsx`: صندوق المعاود.
- `lib/catalog/intake/client/`: دالة تنظيف الاسم.
- `lib/catalog/intake/shared.ts`: المنتوج المقبول اللي عندو تعديل يستنى يبقى `approved` مع حقل يقول بلي عندو تعديل.
- `i18n.ts` (عربي وفرنسي) و `intake.css` (القسم 5).
- بلا migration.
- اختبارات: تنظيف الاسم، `start(only)`، مجموعة المنتوج المقبول اللي عندو تعديل. ومن بعد تجربة في المتصفح على مقاس التليفون وصور قبل الـ push.

## 4. قرارات مول المشروع (2026-12-01)

1. تبويبات.
2. فلتر «ناقصين، أسئلة، كاملين» تنحّى في القائمة المشتركة، والتبويبات خذاو بلاصتو. الرابط بلا رمز بقى كيما كان.
3. المنتوج المقبول اللي عندو تعديل يستنى: يبقى في تبويبو بعلامتين («موجود من قبل» + «تعديل يستنى المراجعة»).
4. العلامة الخضراء تكتب «موجود من قبل»، والتبويب «موجودين من قبل». بلا اسم التطبيق.

واش تزاد وقت البناء:

- «ما يتبعثش» ينكتب غير على بطاقة عندها حاجة تتبعث. منتوج مقبول ما مسّو حد وما عندوش صورة ما يتعدّش في «ما يتبعثوش».
- الزر العايم «ابعث» يتخبّى كي بطاقة الإرسال تبان، حتى في القائمة المشتركة (كان يبقى فوقها مور شاشة الرمز).
- «لا، منتوج آخر» في تنبيه الاسم المعاود يتنسى كي الصفحة تتعاود تتحل.

## 5. الـ CSS المقترح (يتزاد في `intake.css`)

```css
.ci [data-g="approved"] { --tone: #126e34; --tint: #e3f3dc; }
.ci [data-g="waiting"] { --tone: #934b00; --tint: #ffefc0; }
.ci [data-g="draft"] { --tone: #4f4a44; --tint: #ebe6df; }

.ci-sechead .ci-new { min-block-size: 40px; padding-inline: 12px 16px; border: 0; border-radius: 999px; background: var(--ci-ink); color: #fff; font-weight: 700; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; }

.ci-secs { position: sticky; inset-block-start: 0; z-index: 6; display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-inline: -16px; padding: 8px 16px 10px; background: var(--ci-bg); }
.ci-sec { min-block-size: 62px; border: 1.5px solid var(--ci-line); background: var(--ci-card); border-radius: 16px; padding: 6px 10px 8px; display: flex; flex-direction: column; text-align: start; min-inline-size: 0; }
.ci-sec b { font-size: 21px; line-height: 1.3; display: inline-flex; align-items: center; gap: 7px; }
.ci-sec b::before { content: ""; inline-size: 9px; block-size: 9px; border-radius: 50%; background: var(--tone); }
.ci-sec span { font-size: 12px; font-weight: 600; color: var(--ci-mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ci-sec[aria-pressed="true"] { background: var(--tint); border-color: var(--tone); box-shadow: 0 3px 0 var(--tone); }
.ci-sec[aria-pressed="true"] span { color: var(--tone); font-weight: 700; }
.ci-secnote { display: flex; align-items: center; justify-content: space-between; gap: 10px; color: var(--ci-mute); font-size: 13px; margin-block: 2px 10px; }
.ci-link { border: 0; background: transparent; color: var(--ci-ink); font-weight: 700; font-size: 14px; text-decoration: underline; text-underline-offset: 3px; min-block-size: 44px; padding-inline: 4px; white-space: nowrap; }

.ci-pc { position: relative; display: grid; grid-template-columns: 1fr auto; gap: 10px; align-items: center; background: var(--ci-card); border: 1.5px solid var(--ci-line); border-radius: 18px; padding: 12px; padding-inline-start: 18px; box-shadow: var(--ci-sh2); }
.ci-pc::before { content: ""; position: absolute; inset-block: 14px; inset-inline-start: 7px; inline-size: 4px; border-radius: 4px; background: var(--tone); }
.ci-pc[data-g="draft"] { border-style: dashed; border-color: var(--ci-line2); box-shadow: none; }
.ci-pcmain { display: grid; grid-template-columns: 60px 1fr; gap: 12px; align-items: center; text-align: start; border: 0; background: transparent; padding: 0; min-inline-size: 0; }
.ci-pc .ci-thumb { inline-size: 60px; block-size: 60px; border-radius: 14px; }
.ci-pc .ci-cname { font-size: 15.5px; line-height: 1.35; }
.ci-tagst { display: inline-flex; align-items: center; gap: 5px; align-self: flex-start; font-size: 12px; font-weight: 700; line-height: 22px; padding-inline: 7px 10px; border-radius: 999px; background: var(--tint); color: var(--tone); white-space: nowrap; }
.ci-tagst .ci-i { inline-size: 13px; block-size: 13px; stroke-width: 2.6; }
.ci-tagst + .ci-tagst { margin-block-start: 2px; }
.ci-act { min-block-size: 44px; min-inline-size: 74px; padding-inline: 12px; border-radius: 12px; border: 1.5px solid var(--ci-line2); background: var(--ci-card); font-weight: 700; font-size: 14.5px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
.ci-act .ci-i { inline-size: 16px; block-size: 16px; }
.ci-act.ci-go { background: var(--ci-acc); border-color: var(--ci-acc); color: var(--ci-on-acc); }

.ci-pick { inline-size: 32px; block-size: 32px; border-radius: 50%; border: 2px solid var(--ci-line2); background: var(--ci-card); display: grid; place-items: center; color: transparent; margin-inline: 6px; }
.ci-pc[aria-checked="true"] { border-style: solid; border-color: var(--ci-acc); background: var(--ci-tint); }
.ci-pc[aria-checked="true"] .ci-pick { background: var(--ci-acc); border-color: var(--ci-acc); color: var(--ci-on-acc); }
.ci-pc[aria-disabled="true"] { opacity: 0.55; }

.ci-dup { background: #fff6da; border: 1.5px solid #e6c15c; border-radius: 16px; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.ci-dup h4 { margin: 0; font-size: 15.5px; font-weight: 700; color: #5a3900; display: flex; align-items: center; gap: 8px; }
.ci-dupcard { display: grid; grid-template-columns: 52px 1fr; gap: 10px; align-items: center; background: #fff; border-radius: 12px; padding: 8px; }
.ci-dupact { display: grid; grid-template-columns: 1.35fr 1fr; gap: 8px; }
```

أيقونات جدد للعلامات: ساعة (`M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z`) وقلم (`M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4`). الباقي كاين في `icons.tsx`.

</div>
