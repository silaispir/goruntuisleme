# Görüntü İşleme — El Hareketleriyle Katedral

🔗 **Canlı demo:** https://goruntuisleme-five.vercel.app
(kamerasız demo modu: https://goruntuisleme-five.vercel.app/?demo)

Web kamerasından el takibi (MediaPipe Hand Landmarker) yapıp, el hareketleriyle 3D bir gotik katedralin (Three.js) ışıklarını kontrol eden tarayıcı uygulaması.

| Hareket | Etki |
|---|---|
| **L işareti** (başparmak + işaret parmağı) | Sıcak avize ve pencere ışıkları açılır |
| **Tek açık el** | Sahne mora döner, neon sütunlar yükselir (el ne kadar yukarıdaysa o kadar yüksek) |
| **İki açık el** | Tüm sütunlar tam yükselir, vitray ve halıdaki mozaik ışıklar yanar |
| İki elin arasını açıp kapamak | Renk pembe ↔ mor/mavi arasında kayar |
| **✌️ V işareti** | Katedralde yükselen kıvılcım / ateş böceği parçacıkları |
| **☝️ İşaret parmağı** | Parmağını takip eden parlak ışık küresi; arkasında spiral kıvılcım kuyruğu bırakır |
| **🫶 İki elle kalp** | Işık parçacıkları uçup kalbin içinde **ENES** yazısını oluşturur, kalp atışıyla atar |
| **🖐️ Sağ / sol el** | Sağ el sağ kolon sırasını, sol el sol sırayı kontrol eder: el yukarı çıktıkça kolondaki renk yükselir, el yana yatınca renk değişir |
| **🤏 Başparmak + işaret** | Parmakları dokundurup açtıkça vitraydaki ışıklar yanıp söner (açtıkça hızlanır) |
| **✊ Yumruk** | Yerde yayılan şok dalgası, flaş ve kamera sarsıntısı |
| **🤘 Rock işareti** | Disko modu: dönen lazerler, renk döngüsü, strobe |
| **👋 Hızlı el sallama** | Kıvılcım patlaması |

Üst panel: ayna görüntüsü, nane yeşili filtre, el noktaları (pembe), parmak çizgileri, parmak ucu neon izleri, kıvılcımlar, ışık küresi, yumruk halkası ve kalp + ENES yazısı.
Alt panel: prosedürel olarak üretilen katedral + bloom efekti.

## Çalıştırma

Derleme gerekmez, statik site:

```bash
python -m http.server 5173
# http://localhost:5173  (kamerasız demo: http://localhost:5173/?demo)
```

Kamera izni için `localhost` veya HTTPS gerekir (Vercel otomatik HTTPS verir).

## Dosyalar

- `index.html` — sayfa ve import map
- `style.css` — düzen ve webcam filtresi
- `main.js` — kamera, el takibi, hareket tanıma, durum yumuşatma, demo modu
- `scene.js` — Three.js katedral, neon sütunlar, vitray shader'ı, bloom
