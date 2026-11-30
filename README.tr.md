# YouTube Playables — üç HTML5 oyunu

Üç tam oynanabilir mobil oyun, Playables sertifikasyon kurallarına göre yazıldı.
Hiçbir harici görsel, font veya ses dosyası yok: tüm grafikler canvas'ta prosedürel
çiziliyor, tüm sesler WebAudio ile sentezleniyor. Tek harici istek Playables SDK'sı.

| Oyun | Tür | Bölüm | Öne çıkan |
|---|---|---|---|
| **Prism Sort** | Renk ayırma bulmacası | 120 (sonra sonsuz) | Her bölüm çözücüyle doğrulanmış, gerçek "par" değeri |
| **Neon Breaker** | Top fırlatmalı tuğla kırma | 100 (sonra sonsuz) | Alt adımlı fizik, bomba tuğlalar, top toplama |
| **Cube Blast** | 8×8 blok yerleştirme | 100 (sonra sonsuz) | Combo çarpanı, sıra hedefi, ölü-parça koruması |

## Hızlı başlangıç

```bash
npm run dev
```

Sonra tarayıcıda `http://localhost:4173` — üç oyunun da bağlantısı orada.

## Komutlar

```bash
npm run dev       # yerel sunucu (localhost:4173)
npm run levels    # Prism Sort bölüm tablosunu yeniden üret
npm run test      # headless duman testi (5 ekran oranı + kural doğrulama)
npm run build     # dist/<oyun>/index.html tek dosya bundle'ları
npm run zip       # dist/<oyun>.zip gönderim paketleri
npm run check     # test + build birlikte
```

## Klasör yapısı

```
shared/          her üç oyunun paylaştığı katman
  ytshim.js        Playables SDK adaptörü (reklam, kayıt, yaşam döngüsü)
  core.js          döngü, duraklatma sözleşmesi, girdi, tween, parçacık
  audio.js         prosedürel ses sentezi (sıfır ses dosyası)
  ui.js            buton, modal, toast, ödüllü reklam akışı
  style.css        sayfa kabuğu

games/<oyun>/    oyuna özel mantık + index.html
dist/<oyun>/     gönderime hazır tek dosya (build çıktısı)
tools/           build, bölüm üreteci, duman testi, yerel sunucu
```

## Mimari notlar

**Ölçeklendirme.** Her şey `unit` cinsinden ölçülür (1 unit = kısa kenarın %1'i).
Sabit piksel yok, bu yüzden 9:32 telefondan 32:9 monitöre kadar her oranda düzen
bozulmadan çalışır. `resize` sırasında oyun durumu korunur.

**Duraklatma.** `Game.setPaused(true)` `requestAnimationFrame`'i tamamen iptal eder —
fizik, zamanlayıcı, animasyon hiçbiri ilerlemez. Sertifikasyonda en sık takılan
madde bu.

**Kayıt.** Tek kaynak `ytgame.game.saveData/loadData`. `localStorage` yalnızca
Playables dışında, geliştirme sırasında kullanılır.

**Ses.** YouTube'un kısma anahtarı otoriterdir: oyun içi ses düğmesi, SDK ses
kapalıyken sesi geri açamaz.

**Reklam.** Ödül yalnızca `requestRewardedAd()` `true` döndürdüğünde verilir.
Her ödüllü reklam düğmesinin önce bir jeton alternatifi vardır — reklam, oyuncu
jetonu yetmediğinde devreye giren ikinci yoldur, tek yol değil.

## Test

`npm run test` 31 kontrol çalıştırır, hepsi Node içinde ve
`requestAnimationFrame`'e bağlı olmadan:

**Her oyun için** — beş ekran oranında (9:32'den 32:9'a) başlatma, yükleme →
ana menü → oyun geçişleri, rastgele 140 dokunuşluk fuzz, 40 ardışık bölüm,
bölüm ortasında yeniden boyutlandırma, duraklatma sözleşmesi.

**Prism Sort** — 120 bölümün tamamı çözülebilir mi, kayıtlı çözümler gerçekten
kazandırıyor mu, ipucu her zaman geçerli hamle mi öneriyor.

**Denge botları** — bu oyunların en sinsi hatası "matematiksel olarak
kazanılamaz bölüm". İki bot bunu kovalıyor:

- *Neon Breaker*: tuğlalara nişan alan ama isabetsiz bir bot 16 bölümü oynar.
  Bölüm ya bitirilmeli ya da tuğlaların %75'i düşmüş olmalı. Ayrıca her turun
  bittiği doğrulanır — top sonsuza kadar sekerse test patlar.
- *Cube Blast*: açgözlü bir bot 12 bölümü üçer denemeyle oynar. Hedefe
  ulaşılabilir olmalı ve parça bütçesi anlamsız derecede bol olmamalı.

Bu botlar geliştirme sırasında üç gerçek hata yakaladı: sonsuza kadar sıkışan
top, bölüm yüklendikten sonra patlayıp oyunu donduran bekleyen zafer modalı, ve
kazanılması imkânsız zorluk eğrileri.
