// Sleeps for argv[2] ms, then prints "done".
setTimeout(() => process.stdout.write('done'), Number(process.argv[2] ?? 1000));
