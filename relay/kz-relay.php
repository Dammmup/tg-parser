<?php
// Посредник для tg-parser: OLX и Krisha отвечают 403 зарубежным адресам (Vercel, VPS в Европе),
// поэтому бот ходит к ним через этот файл на казахстанском PHP-хостинге.
// Установка: положи файл на хостинг под любым неочевидным именем, впиши ключ ниже,
// в переменные бота добавь FETCH_RELAY_URL (адрес файла) и FETCH_RELAY_KEY (тот же ключ).

$RELAY_KEY = ''; // ключ: случайная строка от 32 символов, например результат `openssl rand -hex 24`
$ALLOW_IPS = []; // необязательно: IP, которым можно без ключа (сервер с постоянным адресом)

$gotKey = $_SERVER['HTTP_X_RELAY_KEY'] ?? '';
$keyOk = strlen($RELAY_KEY) >= 32 && is_string($gotKey) && hash_equals($RELAY_KEY, $gotKey);
$ipOk = in_array($_SERVER['REMOTE_ADDR'] ?? '', $ALLOW_IPS, true);
if (!$keyOk && !$ipOk) { http_response_code(404); exit; }

$u = $_GET['u'] ?? '';
$p = is_string($u) ? parse_url($u) : false;
if (!$p || ($p['scheme'] ?? '') !== 'https' || !preg_match('/(^|\.)(olx|krisha)\.kz$/i', $p['host'] ?? '')) {
  http_response_code(400); echo 'relay: bad url'; exit;
}

$fwd = [];
foreach (['HTTP_USER_AGENT' => 'User-Agent', 'HTTP_ACCEPT' => 'Accept', 'HTTP_ACCEPT_LANGUAGE' => 'Accept-Language', 'HTTP_REFERER' => 'Referer'] as $k => $h) {
  if (!empty($_SERVER[$k])) $fwd[] = $h . ': ' . $_SERVER[$k];
}
$c = curl_init($u);
curl_setopt_array($c, [
  CURLOPT_RETURNTRANSFER => true, CURLOPT_FOLLOWLOCATION => true, CURLOPT_MAXREDIRS => 5,
  CURLOPT_PROTOCOLS => CURLPROTO_HTTPS, CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
  CURLOPT_TIMEOUT => 22, CURLOPT_HTTPHEADER => $fwd, CURLOPT_ENCODING => '',
]);
$b = curl_exec($c);
if ($b === false) { http_response_code(502); echo 'relay: ' . curl_error($c); exit; }
$code = curl_getinfo($c, CURLINFO_HTTP_CODE);
$ct = curl_getinfo($c, CURLINFO_CONTENT_TYPE);
http_response_code($code ?: 502);
if ($ct) header('Content-Type: ' . $ct);
header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');
echo $b;
