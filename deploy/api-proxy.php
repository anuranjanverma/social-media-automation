<?php
// Reverse proxy /api/* to the local Python backend on 127.0.0.1:8765.
//
// The backend binds to localhost and only accepts local Host headers, so a
// server-side reverse proxy forwards requests with Host: 127.0.0.1:8765.
// Apache mod_proxy ([P] rewrites) is disabled on the shared host; this script
// is the equivalent, and only ever serves request URIs under /api/.
if (strpos($_SERVER['REQUEST_URI'], '/api/') !== 0) {
    http_response_code(404);
    exit;
}

$target = 'http://127.0.0.1:8765' . $_SERVER['REQUEST_URI'];
$method = $_SERVER['REQUEST_METHOD'];

$headers = [];
foreach ($_SERVER as $k => $v) {
    if (strpos($k, 'HTTP_') === 0) {
        $name = substr($k, 5);
        if ($name === 'HOST') continue; // curl sets Host: 127.0.0.1:8765
        $headers[] = str_replace('_', '-', $name) . ': ' . $v;
    }
}
if (isset($_SERVER['CONTENT_TYPE'])) {
    $headers[] = 'Content-Type: ' . $_SERVER['CONTENT_TYPE'];
}
if (!empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION']) && empty($_SERVER['HTTP_AUTHORIZATION'])) {
    $headers[] = 'Authorization: ' . $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
}

$body = file_get_contents('php://input');

$ch = curl_init($target);
curl_setopt($ch, CURLOPT_CUSTOMREQUEST, $method);
curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
curl_setopt($ch, CURLOPT_FOLLOWLOCATION, false);
curl_setopt($ch, CURLOPT_CONNECTTIMEOUT, 5);
curl_setopt($ch, CURLOPT_TIMEOUT, 120);
if ($body !== '' && $body !== false) {
    curl_setopt($ch, CURLOPT_POSTFIELDS, $body);
}
curl_setopt($ch, CURLOPT_HEADERFUNCTION, function ($ch, $line) {
    $len = strlen($line);
    $trim = trim($line);
    if ($trim === '') return $len;
    if (stripos($trim, 'HTTP/') === 0) {
        $parts = explode(' ', $trim, 3);
        http_response_code((int)($parts[1] ?? 502));
        return $len;
    }
    $lname = strtolower(trim(explode(':', $trim, 2)[0]));
    if (in_array($lname, ['transfer-encoding', 'connection', 'content-length', 'keep-alive', 'upgrade'], true)) {
        return $len;
    }
    header($trim, false);
    return $len;
});
curl_exec($ch);
if (curl_errno($ch)) {
    http_response_code(502);
    header('Content-Type: application/json');
    echo json_encode(['ok' => false, 'error' => 'Backend unavailable']);
}
curl_close($ch);
